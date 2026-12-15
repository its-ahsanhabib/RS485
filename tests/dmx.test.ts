import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DMX_BUS,
  DMX_CHAR_MS,
  DmxSender,
  buildDmxFrame,
  frameTimeMs,
  isDmxBus,
  maxRefreshHz,
  type DmxDeps,
} from '../src/protocols/dmx';
import { MockTransport } from '../src/transport/mock';
import { abortableSleep } from '../src/util/sleep';
import { DEFAULT_BUS, charTimeMs } from '../src/transport/types';

describe('DMX512 line settings and timing', () => {
  it('250 kbaud 8N2: a character is 44 µs', () => {
    expect(DMX_BUS).toEqual({
      baudRate: 250000,
      dataBits: 8,
      parity: 'none',
      stopBits: 2,
      interFrameMs: null,
    });
    expect(DMX_CHAR_MS).toBeCloseTo(0.044, 6);
    expect(charTimeMs({ ...DMX_BUS })).toBeCloseTo(DMX_CHAR_MS, 9); // agrees with the general formula
  });

  it('recognises the DMX bus settings', () => {
    expect(isDmxBus({ ...DMX_BUS })).toBe(true);
    expect(isDmxBus({ ...DMX_BUS, stopBits: 1 })).toBe(false);
    expect(isDmxBus({ ...DMX_BUS, baudRate: 115200 })).toBe(false);
    expect(isDmxBus({ ...DEFAULT_BUS })).toBe(false);
  });

  it('a full 512-slot packet takes ~23.6 ms, so about 42 Hz at most; fewer slots go faster', () => {
    expect(frameTimeMs(512, 1)).toBeCloseTo(1 + 0.044 + 513 * 0.044, 6);
    expect(maxRefreshHz(512, 1)).toBeCloseTo(42.3, 1);
    expect(maxRefreshHz(24, 1)).toBeGreaterThan(300);
    expect(maxRefreshHz(512, 0.1)).toBeGreaterThan(maxRefreshHz(512, 5));
  });
});

describe('buildDmxFrame', () => {
  it('start code 0x00, then the slots', () => {
    expect([...buildDmxFrame([255, 128, 0, 7], 4)]).toEqual([0, 255, 128, 0, 7]);
    expect(buildDmxFrame(new Uint8Array(512), 512)).toHaveLength(513);
  });
  it('pads missing channels with 0, clamps the slot count to 1–512, masks to a byte', () => {
    expect([...buildDmxFrame([9], 4)]).toEqual([0, 9, 0, 0, 0]);
    expect(buildDmxFrame([1, 2, 3], 0)).toHaveLength(2);
    expect(buildDmxFrame([1, 2, 3], 9999)).toHaveLength(513);
    expect([...buildDmxFrame([256, 511, -1], 3)]).toEqual([0, 0, 255, 255]);
  });
});

describe('DmxSender', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function rig(opts: Partial<ConstructorParameters<typeof DmxSender>[1]> = {}, sendDelayMs = 0) {
    const log: Array<{ what: 'break' | 'data'; t: number; v: number | Uint8Array }> = [];
    const deps: DmxDeps = {
      now: () => Date.now(),
      sendBreak: async (ms) => void log.push({ what: 'break', t: Date.now(), v: ms }),
      send: async (b) => {
        if (sendDelayMs) await new Promise((r) => setTimeout(r, sendDelayMs));
        log.push({ what: 'data', t: Date.now(), v: b });
      },
      sleep: abortableSleep,
    };
    const values = new Uint8Array(512);
    const errors: string[] = [];
    const s = new DmxSender(deps, { slots: 512, hz: 25, breakMs: 1, ...opts }, () => values, {
      onError: (m) => errors.push(m),
    });
    return { s, log, values, errors };
  }

  it('sends BREAK then the packet, over and over, at the requested rate', async () => {
    const { s, log } = rig({ hz: 20 });
    s.start();
    await vi.advanceTimersByTimeAsync(1000);
    await s.stop();
    const data = log.filter((l) => l.what === 'data');
    expect(data.length).toBeGreaterThanOrEqual(20);
    expect(data.length).toBeLessThanOrEqual(21);
    // strictly alternating BREAK, data, BREAK, data …
    expect(log.map((l) => l.what)).toEqual(log.map((_, i) => (i % 2 ? 'data' : 'break')));
    expect(log[0]!.v).toBe(1); // 1 ms BREAK
    const gaps = data.slice(1).map((d, i) => d.t - data[i]!.t);
    expect(gaps.every((g) => g === 50)).toBe(true);
    expect((data[0]!.v as Uint8Array).length).toBe(513);
    expect(s.packets).toBe(data.length);
  });

  it('caps the rate at what the line allows (512 slots ≈ 42 Hz)', async () => {
    const { s, log } = rig({ hz: 200, slots: 512 });
    expect(s.effectiveHz).toBeCloseTo(42.3, 1);
    s.start();
    await vi.advanceTimersByTimeAsync(1000);
    await s.stop();
    expect(log.filter((l) => l.what === 'data').length).toBeLessThanOrEqual(46); // ≈ 42 Hz, nowhere near the 200 Hz asked for;
    const small = rig({ hz: 100, slots: 24 });
    expect(small.s.effectiveHz).toBe(100);
  });

  it('a slow send does not push later packets later than the period allows', async () => {
    const { s, log } = rig({ hz: 10 }, 30); // each send takes 30 ms of a 100 ms period
    s.start();
    await vi.advanceTimersByTimeAsync(1000);
    const stopped = s.stop(); // a send in flight is allowed to finish
    await vi.advanceTimersByTimeAsync(100);
    await stopped;
    const data = log.filter((l) => l.what === 'data');
    const gaps = data.slice(1).map((d, i) => d.t - data[i]!.t);
    expect(gaps.every((g) => g === 100)).toBe(true);
  });

  it('reads the channel values for every packet, so a change shows up in the next one', async () => {
    const { s, log, values } = rig({ hz: 10, slots: 4 });
    s.start();
    await vi.advanceTimersByTimeAsync(250);
    values[0] = 200;
    values[3] = 9;
    await vi.advanceTimersByTimeAsync(300);
    await s.stop();
    const frames = log.filter((l) => l.what === 'data').map((l) => [...(l.v as Uint8Array)]);
    expect(frames[0]).toEqual([0, 0, 0, 0, 0]);
    expect(frames.at(-1)).toEqual([0, 200, 0, 0, 9]);
    expect(frames.every((f) => f.length === 5)).toBe(true);
  });

  it('stop() ends the loop at once and nothing more is sent; it can be restarted', async () => {
    const { s, log } = rig({ hz: 10 });
    s.start();
    await vi.advanceTimersByTimeAsync(350);
    const stopped = s.stop();
    await vi.advanceTimersByTimeAsync(1);
    await stopped;
    const n = log.length;
    expect(s.running).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(log.length).toBe(n);
    s.start();
    await vi.advanceTimersByTimeAsync(150);
    await s.stop();
    expect(log.length).toBeGreaterThan(n);
  });

  it('a failure (port gone, BREAK unsupported, transmit locked) stops it and reports why', async () => {
    const errors: string[] = [];
    let calls = 0;
    const deps: DmxDeps = {
      now: () => Date.now(),
      sendBreak: async () => {
        if (++calls === 3) throw new Error('Port is read-only (Sniffer is active)');
      },
      send: async () => {},
      sleep: async () => {},
    };
    const s = new DmxSender(deps, { slots: 8, hz: 40, breakMs: 1 }, () => new Uint8Array(8), {
      onError: (m) => errors.push(m),
    });
    s.start();
    await vi.advanceTimersByTimeAsync(50);
    expect(errors).toEqual(['Port is read-only (Sniffer is active)']);
    expect(s.running).toBe(false);
    expect(s.packets).toBe(2);
  });

  it('works end to end on the mock port: BREAK and 513-byte packets reach the wire', async () => {
    const t = new MockTransport({ mode: 'loopback' });
    await t.open({ ...DMX_BUS });
    const s = new DmxSender(
      {
        now: () => Date.now(),
        sendBreak: (ms) => t.setBreak(ms),
        send: (b) => t.write(b),
        sleep: abortableSleep,
      },
      { slots: 512, hz: 30, breakMs: 1 },
      () => Uint8Array.from({ length: 512 }, (_, i) => i & 0xff),
    );
    s.start();
    await vi.advanceTimersByTimeAsync(500);
    await s.stop();
    expect(t.breaks.length).toBeGreaterThanOrEqual(14);
    expect(t.written.length).toBe(t.breaks.length);
    expect(t.written[0]![0]).toBe(0); // start code
    expect(t.written[0]![1]).toBe(0);
    expect(t.written[0]![513 - 1]).toBe(511 & 0xff);
  });
});

describe('abortableSleep', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('resolves after the delay, or at once on abort, and never leaves listeners behind', async () => {
    const ac = new AbortController();
    const spyAdd = vi.spyOn(ac.signal, 'addEventListener');
    const spyRemove = vi.spyOn(ac.signal, 'removeEventListener');
    for (let i = 0; i < 50; i++) {
      const p = abortableSleep(10, ac.signal);
      await vi.advanceTimersByTimeAsync(10);
      await p;
    }
    expect(spyAdd).toHaveBeenCalledTimes(50);
    expect(spyRemove).toHaveBeenCalledTimes(50); // every listener removed when its wait ended
    const long = abortableSleep(60_000, ac.signal);
    ac.abort();
    await expect(long).resolves.toBeUndefined();
    await expect(abortableSleep(60_000, ac.signal)).resolves.toBeUndefined(); // already aborted
  });
});

describe('DmxSender: BREAK and packet as one unit', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('uses sendPacket when the host provides it (so nothing can slip between BREAK and data)', async () => {
    const calls: string[] = [];
    const deps: DmxDeps = {
      now: () => Date.now(),
      sleep: abortableSleep,
      sendBreak: async () => void calls.push('break'),
      send: async () => void calls.push('send'),
      sendPacket: async (ms, frame) => void calls.push(`packet:${ms}:${frame.length}`),
    };
    const s = new DmxSender(deps, { slots: 16, hz: 20, breakMs: 2 }, () => new Uint8Array(16));
    s.start();
    await vi.advanceTimersByTimeAsync(120);
    await s.stop();
    expect(calls.length).toBeGreaterThan(1);
    expect(calls.every((c) => c === 'packet:2:17')).toBe(true); // never the separate calls
  });
});
