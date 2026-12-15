import './helpers/polyfills';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FrameStore,
  NO_FILTER,
  matchesFilter,
  isFilterActive,
  type FrameFilter,
} from '../src/modes/sniffer/frameStore';
import { CaptureRecorder, toCaptureFrame, BATCH_FRAMES } from '../src/modes/sniffer/recorder';
import { SnifferPipeline, type SniffFrame } from '../src/modes/sniffer/pipeline';
import { BusTraffic, TRAFFIC_SCRIPT } from '../src/transport/busTraffic';
import { MockTransport } from '../src/transport/mock';
import { DEFAULT_BUS } from '../src/transport/types';
import { RS485DB } from '../src/store/db';
import { appendCaptureFrames, loadCapture, saveCapture } from '../src/store/repo';
import { validateDocument } from '../src/store/exportImport';
import { captureToCsv } from '../src/store/csv';
import {
  connectDemo,
  disconnect,
  getTransport,
  lockReadOnly,
  send,
  sendBreak,
} from '../src/app/connection';
import { request } from '../src/app/exchange';
import { modbusRtu } from '../src/protocols/modbusRtu';
import { appendChecksum } from '../src/crc';
import { parseHex } from '../src/util/hex';
import type { CaptureFrame } from '../src/store/types';

const frame = (n: number, patch: Partial<SniffFrame> = {}): SniffFrame => ({
  n,
  t: n * 10,
  dt: n ? 10 : null,
  hex: '01 03 00 00 00 0A C5 CD',
  len: 8,
  crcOk: true,
  kind: 'request',
  slave: 1,
  fc: 3,
  summary: 'Read Holding Registers: start 0, count 10',
  pairN: null,
  orphan: false,
  split: false,
  joined: false,
  ...patch,
});

describe('FrameStore', () => {
  it('keeps the newest frames in a ring and finds them by sequence number', () => {
    const s = new FrameStore(3);
    for (let i = 0; i < 5; i++) s.add(frame(i));
    expect(s.length).toBe(3);
    expect(s.totalAdded).toBe(5);
    expect(s.firstSeq).toBe(2);
    expect(s.getBySeq(1)).toBeUndefined(); // evicted
    expect(s.getBySeq(2)!.n).toBe(2);
    expect(s.getBySeq(4)!.n).toBe(4);
    expect(s.getBySeq(5)).toBeUndefined();
    expect([0, 1, 2].map((i) => s.viewAt(i)!.n)).toEqual([2, 3, 4]);
    expect(() => s.add(frame(9))).toThrow(/expected frame 5/);
  });

  it('records which slaves and functions were seen (exception bit ignored)', () => {
    const s = new FrameStore();
    s.add(frame(0, { slave: 1, fc: 3 }));
    s.add(frame(1, { slave: 2, fc: 0x84 }));
    s.add(frame(2, { slave: null, fc: null, kind: 'unknown', crcOk: false }));
    expect([...s.slavesSeen].sort()).toEqual([1, 2]);
    expect([...s.fcsSeen].sort((a, b) => a - b)).toEqual([3, 4]);
  });

  describe('filters', () => {
    const mix = (): SniffFrame[] => [
      frame(0, { slave: 1, fc: 3 }),
      frame(1, {
        slave: 1,
        fc: 3,
        kind: 'response',
        hex: '01 03 02 AB CD 00 00',
        summary: 'Read Holding Registers: 1 register',
      }),
      frame(2, { slave: 2, fc: 4, summary: 'Read Input Registers: start 0, count 2' }),
      frame(3, {
        slave: 2,
        fc: 0x84,
        kind: 'exception',
        summary: 'Exception 02: Illegal Data Address (Read Input Registers)',
      }),
      frame(4, {
        slave: 1,
        fc: 3,
        crcOk: false,
        kind: 'unknown',
        summary: 'Bad CRC or incomplete (8 bytes)',
      }),
      frame(5, { slave: null, fc: null, crcOk: false, kind: 'unknown', hex: '', len: 0 }),
    ];
    const f = (p: Partial<FrameFilter>): FrameFilter => ({ ...NO_FILTER, ...p });
    const ids = (s: FrameStore) => Array.from({ length: s.viewLength }, (_, i) => s.viewAt(i)!.n);

    it('by slave, function (also finds its exceptions), CRC status and text', () => {
      const s = new FrameStore();
      mix().forEach((x) => s.add(x));
      s.setFilter(f({ slave: 2 }));
      expect(ids(s)).toEqual([2, 3]);
      s.setFilter(f({ fc: 4 }));
      expect(ids(s)).toEqual([2, 3]);
      s.setFilter(f({ crc: 'bad' }));
      expect(ids(s)).toEqual([4, 5]);
      s.setFilter(f({ crc: 'ok' }));
      expect(ids(s)).toEqual([0, 1, 2, 3]);
      s.setFilter(f({ text: 'abcd' })); // hex without spaces
      expect(ids(s)).toEqual([1]);
      s.setFilter(f({ text: 'illegal address' }));
      expect(ids(s)).toEqual([3]);
      s.setFilter(f({ text: 'exception' }));
      expect(ids(s)).toEqual([3]);
      s.setFilter(f({ text: '#4' }));
      expect(ids(s)).toEqual([4]);
      s.setFilter(f({ slave: 1, crc: 'ok', fc: 3 }));
      expect(ids(s)).toEqual([0, 1]);
      s.setFilter(NO_FILTER);
      expect(ids(s)).toEqual([0, 1, 2, 3, 4, 5]);
    });

    it('stays up to date as frames arrive, and survives eviction (compared with a brute-force scan)', () => {
      const s = new FrameStore(50);
      const flt = f({ slave: 2, crc: 'ok' });
      let seed = 5;
      const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
      const all: SniffFrame[] = [];
      for (let i = 0; i < 400; i++) {
        const fr = frame(i, { slave: 1 + Math.floor(rnd() * 3), crcOk: rnd() > 0.3 });
        all.push(fr);
        s.add(fr);
        if (i === 120) s.setFilter(flt); // filter switched on mid-stream
        if (i >= 120 && i % 37 === 0) {
          const want = all
            .slice(-50)
            .filter((x) => matchesFilter(x, flt))
            .map((x) => x.n);
          expect(ids(s)).toEqual(want);
        }
      }
      expect(ids(s)).toEqual(
        all
          .slice(-50)
          .filter((x) => matchesFilter(x, flt))
          .map((x) => x.n),
      );
    });

    it('a filter that matches nothing, and clear()', () => {
      const s = new FrameStore();
      mix().forEach((x) => s.add(x));
      s.setFilter(f({ text: 'no such thing' }));
      expect(s.viewLength).toBe(0);
      expect(s.viewAt(0)).toBeUndefined();
      s.clear();
      expect(s.length).toBe(0);
      s.add(frame(6)); // numbering continues, so pair references stay valid
      expect(s.totalAdded).toBe(7);
      expect(s.getBySeq(6)!.n).toBe(6);
    });

    it('isFilterActive', () => {
      expect(isFilterActive(NO_FILTER)).toBe(false);
      expect(isFilterActive(f({ text: '  ' }))).toBe(false);
      expect(isFilterActive(f({ crc: 'bad' }))).toBe(true);
      expect(isFilterActive(f({ slave: 0 }))).toBe(true);
    });
  });
});

describe('CaptureRecorder (batched writes)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const cf = (i: number): CaptureFrame => ({ t: i, dir: 'bus', hex: '01 03', crcOk: true });

  it('writes in batches of N frames, not one per frame', async () => {
    const writes: number[] = [];
    const r = new CaptureRecorder({
      write: async (b) => void writes.push(b.length),
      batchSize: 200,
      intervalMs: 1000,
    });
    for (let i = 0; i < 1234; i++) r.add(cf(i));
    await r.flush();
    expect(writes).toEqual([200, 200, 200, 200, 200, 200, 34]);
    expect(r.count).toBe(1234);
    expect(r.batches).toBe(7);
  });

  it('flushes a partial batch after the interval', async () => {
    const writes: number[] = [];
    const r = new CaptureRecorder({
      write: async (b) => void writes.push(b.length),
      batchSize: 200,
      intervalMs: 1000,
    });
    r.add(cf(0));
    r.add(cf(1));
    await vi.advanceTimersByTimeAsync(999);
    expect(writes).toEqual([]);
    await vi.advanceTimersByTimeAsync(2);
    expect(writes).toEqual([2]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(writes).toEqual([2]); // no empty writes
  });

  it('writes are serialised and in order even when a write is slow', async () => {
    const order: number[] = [];
    let active = 0;
    let maxActive = 0;
    const r = new CaptureRecorder({
      batchSize: 2,
      write: async (b) => {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise((res) => setTimeout(res, 50 - b[0]!.t * 5));
        order.push(b[0]!.t);
        active--;
      },
    });
    for (let i = 0; i < 6; i++) r.add(cf(i));
    const done = r.flush();
    await vi.advanceTimersByTimeAsync(1000);
    await done;
    expect(order).toEqual([0, 2, 4]);
    expect(maxActive).toBe(1);
  });

  it('a failed write is reported once and recording stops cleanly', async () => {
    const onError = vi.fn();
    const r = new CaptureRecorder({
      write: async () => Promise.reject(new Error('disk full')),
      batchSize: 1,
      onError,
    });
    r.add(cf(0));
    r.add(cf(1));
    await r.flush();
    r.add(cf(2));
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]![0].message).toBe('disk full');
    expect(r.hasFailed).toBe(true);
    expect(r.count).toBe(2); // frames after the failure are not counted
  });

  it('converts a sniffed frame to the capture format; only responses carry a pair id', () => {
    const req = toCaptureFrame(frame(0), { slave: 1 });
    expect(req).toEqual({
      t: 0,
      dir: 'bus',
      hex: '01 03 00 00 00 0A C5 CD',
      crcOk: true,
      protocol: 'modbus-rtu',
      kind: 'request',
      decoded: { slave: 1 },
    });
    const res = toCaptureFrame(frame(1, { kind: 'response', pairN: 0, t: 12.34567 }), null);
    expect(res).toMatchObject({ t: 12.346, kind: 'response', pairId: 'f-0' });
    expect(res).not.toHaveProperty('decoded');
    expect(BATCH_FRAMES).toBe(200);
  });
});

describe('recording into IndexedDB', () => {
  let db: RS485DB;
  beforeEach(async () => {
    db = new RS485DB(`sniff-${Math.random()}`);
    await db.open();
  });
  afterEach(async () => {
    db.close();
    await RS485DB.delete(db.name);
  });

  it('batches land in the capture, in order, as a valid exportable capture', async () => {
    const id = 'cap-1';
    await saveCapture(db, {
      id,
      name: 'Sniff',
      bus: { ...DEFAULT_BUS },
      startedAt: '2026-12-15T20:00:00.000Z',
      frames: [],
    });
    const rec = new CaptureRecorder({
      write: (b) => appendCaptureFrames(db, id, b),
      batchSize: 200,
      intervalMs: 50,
    });
    const frames: CaptureFrame[] = [];
    for (let i = 0; i < 1234; i++) {
      const f: CaptureFrame = {
        t: i * 1.5,
        dir: 'bus',
        hex: '01 03 00 00 00 0A C5 CD',
        crcOk: i % 9 !== 0,
        protocol: 'modbus-rtu',
        kind: i % 2 ? 'response' : 'request',
        ...(i % 2 ? { pairId: `f-${i - 1}` } : {}),
      };
      frames.push(f);
      rec.add(f);
    }
    await rec.flush();
    const cap = (await loadCapture(db, id))!;
    expect(cap.frames).toEqual(frames);
    expect(rec.batches).toBeLessThanOrEqual(Math.ceil(1234 / 200) + 1);
    expect(validateDocument({ schema: 'rs485kit/1', captures: [cap] })).toEqual([]);
    expect(captureToCsv(cap).split('\r\n').length).toBe(1234 + 2); // header + frames + trailing empty
  });
});

describe('BusTraffic demo → pipeline', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('produces a realistic conversation: merged, split, corrupted and unanswered frames, all classified', async () => {
    const frames: SniffFrame[] = [];
    const p = new SnifferPipeline({
      bus: { ...DEFAULT_BUS },
      t0: Date.now(),
      onFrame: (f) => frames.push(f),
    });
    const traffic = new BusTraffic({ emit: (b) => p.push(b, Date.now()), now: () => Date.now() });
    traffic.start();
    await vi.advanceTimersByTimeAsync(200 * 91 + 100); // 91 exchanges
    traffic.stop();
    vi.advanceTimersByTime(20);

    const kinds = (k: string) => frames.filter((f) => f.kind === k);
    expect(kinds('request').length).toBeGreaterThanOrEqual(85);
    expect(kinds('unknown').every((f) => !f.crcOk)).toBe(true);
    expect(kinds('unknown').length).toBe(Math.floor(91 / 11)); // every 11th response is corrupted
    expect(frames.some((f) => f.split)).toBe(true); // merged exchanges were cut apart
    expect(kinds('exception').length).toBeGreaterThan(5);

    // every response pairs with an earlier request of the same slave; none is an orphan
    expect(frames.filter((f) => f.orphan)).toEqual([]);
    for (const r of [...kinds('response'), ...kinds('exception')]) {
      const q = frames[r.pairN!]!;
      expect(q.kind).toBe('request');
      expect(q.slave).toBe(r.slave);
      expect((q.fc! & 0x7f) === (r.fc! & 0x7f)).toBe(true);
    }
    // requests nobody answered (every 13th) simply have no response
    const answered = new Set([...kinds('response'), ...kinds('exception')].map((r) => r.pairN));
    const unanswered = kinds('request').filter((q) => !answered.has(q.n));
    expect(unanswered.length).toBeGreaterThanOrEqual(Math.floor(91 / 13));
    expect(TRAFFIC_SCRIPT.length).toBe(8);
  });

  it('the Demo "bus" port delivers it as chunks and ignores anything we write', async () => {
    const t = new MockTransport({ mode: 'bus' });
    const got: number[] = [];
    t.onData((c) => got.push(c.bytes.length));
    await t.open({ ...DEFAULT_BUS });
    await vi.advanceTimersByTimeAsync(1000);
    expect(got.length).toBeGreaterThan(5);
    const n = got.length;
    await t.write(Uint8Array.of(1, 2, 3));
    await vi.advanceTimersByTimeAsync(5);
    expect(got.length).toBe(n); // no echo, no answer
    await t.close();
    await vi.advanceTimersByTimeAsync(2000);
    expect(got.length).toBeLessThanOrEqual(n + 3); // traffic stops when closed
    expect(t.label).toBe('Demo (bus traffic)');
  });
});

describe('read-only guarantee: nothing can transmit while the sniffer holds the lock', () => {
  afterEach(async () => {
    await disconnect();
  });

  it('send, break and request are all refused; the wire sees nothing; releasing restores sending', async () => {
    expect(await connectDemo('loopback')).toBe(true);
    const port = getTransport() as MockTransport;
    const release = lockReadOnly('Sniffer');

    await expect(send(Uint8Array.of(1, 2, 3))).rejects.toThrow(/read-only \(Sniffer is active\)/);
    await expect(sendBreak(5)).rejects.toThrow(/read-only/);
    const frame = appendChecksum(parseHex('01 03 00 00 00 01').bytes, 'crc16-modbus');
    const r = await request(modbusRtu, frame, { timeoutMs: 50, retries: 2 });
    expect(r.status).toBe('error');
    expect(r.message).toMatch(/read-only/);
    expect(r.attempts).toBe(1); // not retried
    expect(port.written).toEqual([]);
    expect(port.breaks).toEqual([]);

    release();
    await send(Uint8Array.of(9));
    expect(port.written).toHaveLength(1);
  });

  it('a lock held by one owner cannot be released by another', async () => {
    await connectDemo('loopback');
    const port = getTransport() as MockTransport;
    const releaseA = lockReadOnly('Sniffer');
    const releaseB = lockReadOnly('Other');
    releaseA(); // stale owner: must not unlock
    await expect(send(Uint8Array.of(1))).rejects.toThrow(/Other is active/);
    releaseB();
    await send(Uint8Array.of(1));
    expect(port.written).toHaveLength(1);
  });
});
