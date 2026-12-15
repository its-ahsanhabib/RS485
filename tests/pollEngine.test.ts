import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_MAX_COILS,
  DEFAULT_MAX_REGISTERS,
  PollStore,
  Poller,
  defaultJob,
  newStats,
  planChunks,
  recordOutcome,
  resolveJob,
  validatePollJob,
  type PollerDeps,
  type RequestOptions,
} from '../src/modes/poller/pollEngine';
import { performExchange, type ExchangeResult } from '../src/protocols/exchange';
import { modbusRtu } from '../src/protocols/modbusRtu';
import { runExclusive } from '../src/app/requestQueue';
import { MockTransport } from '../src/transport/mock';
import { DEFAULT_BUS } from '../src/transport/types';
import type { PollJob } from '../src/store/types';
import { appendChecksum } from '../src/crc';
import { parseHex } from '../src/util/hex';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const job = (patch: Partial<PollJob> = {}): PollJob => ({
  ...defaultJob(),
  id: 'j',
  name: 'j',
  ...patch,
});

describe('planChunks', () => {
  it('splits 500 registers into 4 requests of 125', () => {
    expect(planChunks(0, 500, 125)).toEqual([
      { start: 0, count: 125, offset: 0 },
      { start: 125, count: 125, offset: 125 },
      { start: 250, count: 125, offset: 250 },
      { start: 375, count: 125, offset: 375 },
    ]);
  });
  it('handles remainders, small and exact fits, and a start offset', () => {
    expect(planChunks(100, 130, 125).map((c) => [c.start, c.count])).toEqual([
      [100, 125],
      [225, 5],
    ]);
    expect(planChunks(0, 1, 125)).toEqual([{ start: 0, count: 1, offset: 0 }]);
    expect(planChunks(0, 125, 125)).toHaveLength(1);
    expect(planChunks(0, 10, 1000)).toHaveLength(1);
    expect(planChunks(0, 0, 125)).toEqual([]);
  });
  it('covers every address exactly once, in order', () => {
    for (const [count, max] of [
      [500, 125],
      [501, 125],
      [65536, 125],
      [2001, 2000],
      [7, 3],
    ] as const) {
      const chunks = planChunks(0, count, max);
      let next = 0;
      for (const c of chunks) {
        expect(c.start).toBe(next);
        expect(c.count).toBeLessThanOrEqual(max);
        next += c.count;
      }
      expect(next).toBe(count);
    }
  });
  it('treats a nonsense maximum as 1', () => {
    expect(planChunks(0, 3, 0)).toHaveLength(3);
  });
});

describe('job validation and defaults', () => {
  it('the default job is valid and uses the documented limits', () => {
    expect(validatePollJob(defaultJob())).toEqual({});
    expect(DEFAULT_MAX_REGISTERS).toBe(125);
    expect(DEFAULT_MAX_COILS).toBe(2000);
    expect(resolveJob(job({ fc: 1, maxPerRequest: undefined })).maxPerRequest).toBe(2000);
    expect(resolveJob(job({ fc: 4, maxPerRequest: undefined })).maxPerRequest).toBe(125);
    expect(resolveJob(job({ fc: 2 })).table).toBe('discrete');
    expect(resolveJob({ id: 'x', name: 'x', slave: 1, fc: 3, start: 0, count: 1 })).toMatchObject({
      intervalMs: 1000,
      timeoutMs: 500,
      retries: 1,
    });
  });
  it('rejects bad values per field', () => {
    expect(validatePollJob(job({ slave: 0 })).slave).toBeTruthy();
    expect(validatePollJob(job({ fc: 5 as never })).fc).toBeTruthy();
    expect(validatePollJob(job({ start: 70000 })).start).toBeTruthy();
    expect(validatePollJob(job({ count: 0 })).count).toBeTruthy();
    expect(validatePollJob(job({ start: 65500, count: 100 })).count).toMatch(/past/);
    expect(validatePollJob(job({ fc: 3, maxPerRequest: 126 })).maxPerRequest).toMatch(/1–125/);
    expect(validatePollJob(job({ fc: 1, maxPerRequest: 2000 }))).toEqual({});
    expect(validatePollJob(job({ intervalMs: -1 })).intervalMs).toBeTruthy();
    expect(validatePollJob(job({ timeoutMs: 1 })).timeoutMs).toBeTruthy();
    expect(validatePollJob(job({ retries: 11 })).retries).toBeTruthy();
    expect(() => new Poller(job({ slave: 0 }), {} as PollerDeps)).toThrow(/Slave/);
  });
});

describe('PollStore', () => {
  it('stores values and flags changes only after the first read', () => {
    const s = new PollStore(100, 4);
    expect(s.apply(0, [1, 2, 3, 4], 10)).toBe(0); // first read: not a change
    expect(s.changedAt[0]).toBe(0);
    expect(s.apply(0, [1, 9, 3, 8], 20)).toBe(2);
    expect([...s.values]).toEqual([1, 9, 3, 8]);
    expect([...s.changedAt]).toEqual([0, 20, 0, 20]);
    expect([...s.updatedAt]).toEqual([20, 20, 20, 20]);
  });
  it('a failed chunk keeps old values but flags them; a good read clears the flag', () => {
    const s = new PollStore(0, 4);
    s.apply(0, [5, 6], 1);
    s.fail(0, 2, 'Timeout');
    expect([...s.values.subarray(0, 2)]).toEqual([5, 6]);
    expect(s.errors).toEqual(['Timeout', 'Timeout', null, null]);
    s.apply(0, [5, 6], 2);
    expect(s.errors[0]).toBeNull();
  });
  it('ignores data past the end and masks to 16 bits', () => {
    const s = new PollStore(0, 2);
    s.apply(1, [0x1ffff, 7, 8], 1);
    expect([...s.values]).toEqual([0, 0xffff]);
  });
});

describe('statistics', () => {
  it('counts attempts, responses, timeouts, CRC errors and the average response time', () => {
    const s = newStats();
    const o = (
      outcome: Parameters<typeof recordOutcome>[1]['outcome'],
      elapsedMs: number | null = null,
    ) => recordOutcome(s, { attempt: 1, outcome, elapsedMs });
    o('ok', 10);
    o('ok', 30);
    o('exception', 20);
    o('timeout');
    o('crc', 5);
    o('mismatch', 5);
    o('error');
    o('aborted');
    expect(s).toMatchObject({
      requests: 6,
      responses: 3,
      exceptions: 1,
      timeouts: 1,
      crcErrors: 1,
      other: 1,
      avgResponseMs: 20,
      minResponseMs: 10,
      maxResponseMs: 30,
    });
  });
  it('has no average before the first response', () => {
    expect(newStats().avgResponseMs).toBeNull();
  });
});

// ------------------------------------------------------------------------------------------------

async function rig(opts: { latencyMs?: number; chunkSize?: number | null } = {}) {
  const now = () => Date.now();
  const transport = new MockTransport({
    mode: 'modbus',
    latencyMs: opts.latencyMs ?? 3,
    chunkSize: opts.chunkSize ?? null,
    now,
  });
  await transport.open({ ...DEFAULT_BUS });

  // Instrument the wire: a request may only be sent when nothing is awaiting an answer.
  let awaiting = false;
  const log = { overlaps: 0, writes: [] as Array<{ t: number; start: number; count: number }> };
  const write = transport.write.bind(transport);
  transport.write = async (b) => {
    if (awaiting) log.overlaps++;
    awaiting = true;
    const dv = new DataView(b.buffer, b.byteOffset);
    log.writes.push({ t: Date.now(), start: dv.getUint16(2), count: dv.getUint16(4) });
    return write(b);
  };
  transport.onData(() => {
    awaiting = false;
  });

  const io = {
    send: (b: Uint8Array) => transport.write(b),
    onRx: (cb: Parameters<MockTransport['onData']>[0]) => transport.onData(cb),
  };
  const deps: PollerDeps = {
    now,
    request: (frame, o: RequestOptions) =>
      runExclusive(() =>
        performExchange(io, modbusRtu, frame, {
          timeoutMs: o.timeoutMs,
          retries: o.retries,
          signal: o.signal,
          onOutcome: o.onOutcome,
          now,
        }),
      ),
    sleep: (ms, signal) =>
      new Promise<void>((resolve) => {
        const t = setTimeout(resolve, ms);
        signal.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true });
      }),
  };
  return { transport, deps, log, io };
}

describe('Poller against the mock slave', () => {
  it('ACCEPTANCE: 500 registers in 4 chunks every second, with no overlapping requests', async () => {
    const { deps, log, transport, io } = await rig();
    const cycles: Array<{ n: number; startedAt: number }> = [];
    const poller = new Poller(job({ start: 0, count: 500, intervalMs: 1000 }), deps, {
      onCycle: (n, startedAt) => cycles.push({ n, startedAt }),
    });
    poller.start();

    // a second part of the app (e.g. the builder) keeps requesting through the same queue
    let other = 0;
    const stopOther = { v: false };
    void (async () => {
      while (!stopOther.v) {
        const frame = appendChecksum(parseHex('01 04 00 00 00 02').bytes, 'crc16-modbus');
        const r = await deps.request(frame, {
          timeoutMs: 500,
          retries: 0,
          signal: new AbortController().signal,
          onOutcome: () => {},
        });
        if (r.status === 'ok') other++;
        await new Promise((res) => setTimeout(res, 150));
      }
    })();

    await vi.advanceTimersByTimeAsync(3050);
    stopOther.v = true;
    await poller.stop();

    // 4 cycles started at t = 0, 1000, 2000, 3000 (the last one may still be mid-flight at 3050)
    expect(cycles.length).toBeGreaterThanOrEqual(3);
    expect(cycles.slice(1).map((c, i) => c.startedAt - cycles[i]!.startedAt)).toEqual(
      cycles.slice(1).map(() => 1000),
    );

    // chunking: every cycle asks 0/125, 125/125, 250/125, 375/125 in that order
    const mine = log.writes.filter((w) => w.count === 125);
    expect(mine.length).toBeGreaterThanOrEqual(12);
    for (let i = 0; i < 12; i++)
      expect(mine[i]).toMatchObject({ start: (i % 4) * 125, count: 125 });

    expect(log.overlaps).toBe(0); // the wire was never used by two requests at once
    expect(other).toBeGreaterThan(5); // ...while the other requester kept being served
    expect(poller.stats.cycles).toBeGreaterThanOrEqual(3);
    expect(poller.stats.timeouts).toBe(0);
    expect(poller.stats.crcErrors).toBe(0);
    expect(poller.stats.requests).toBe(poller.stats.responses);
    expect(poller.stats.avgResponseMs).toBeGreaterThanOrEqual(3);

    // data: holding[i] = i except the two generated signals on 0 and 1
    const s = poller.store;
    for (let i = 2; i < 500; i++) expect(s.values[i], `reg ${i}`).toBe(i);
    expect(s.valid.every((v) => v === 1)).toBe(true);
    expect(s.errors.every((e) => e === null)).toBe(true);
    void transport;
    void io;
  });

  it('CONTROL: the overlap detector does fire when requests bypass the shared queue', async () => {
    const { deps, log, io } = await rig();
    const unqueued: PollerDeps = {
      ...deps,
      request: (frame, o) =>
        performExchange(io, modbusRtu, frame, {
          timeoutMs: o.timeoutMs,
          retries: o.retries,
          signal: o.signal,
          onOutcome: o.onOutcome,
          now: () => Date.now(),
        }),
    };
    const a = new Poller(job({ count: 250, intervalMs: 100 }), unqueued);
    const b = new Poller(job({ count: 250, intervalMs: 100 }), unqueued);
    a.start();
    b.start();
    await vi.advanceTimersByTimeAsync(500);
    await Promise.all([a.stop(), b.stop()]);
    expect(log.overlaps).toBeGreaterThan(0);
  });

  it('sine-wave registers change between cycles; constant ones never flash', async () => {
    const { deps } = await rig();
    const poller = new Poller(job({ start: 0, count: 10, intervalMs: 1000 }), deps);
    poller.start();
    await vi.advanceTimersByTimeAsync(3500);
    await poller.stop();
    expect(poller.store.changedAt[0]).toBeGreaterThan(0);
    expect(poller.store.changedAt[1]).toBeGreaterThan(0);
    for (let i = 2; i < 10; i++) expect(poller.store.changedAt[i]).toBe(0);
  });

  it('a slow cycle (longer than the interval) starts the next one immediately, never overlapping', async () => {
    const { deps, log } = await rig({ latencyMs: 400 }); // 4 chunks × ~400 ms = 1.6 s per cycle
    const starts: number[] = [];
    const poller = new Poller(job({ count: 500, intervalMs: 1000 }), deps, {
      onCycle: (_n, t0) => starts.push(t0),
    });
    poller.start();
    await vi.advanceTimersByTimeAsync(5000);
    await poller.stop();
    expect(starts.length).toBeGreaterThanOrEqual(2);
    expect(starts[1]! - starts[0]!).toBeGreaterThanOrEqual(1600);
    expect(starts[1]! - starts[0]!).toBeLessThan(1700);
    expect(log.overlaps).toBe(0);
  });

  it('an unresponsive slave: every chunk fails with a flag, retries are counted, polling carries on', async () => {
    const { deps } = await rig();
    const fatal = vi.fn();
    const poller = new Poller(
      job({ slave: 9, count: 250, timeoutMs: 50, retries: 1, intervalMs: 500 }),
      deps,
      { onFatal: fatal },
    );
    poller.start();
    await vi.advanceTimersByTimeAsync(1200);
    await poller.stop();
    expect(fatal).not.toHaveBeenCalled();
    expect(poller.stats.cycles).toBeGreaterThanOrEqual(1);
    expect(poller.stats.responses).toBe(0);
    expect(poller.stats.timeouts).toBe(poller.stats.requests);
    expect(poller.stats.timeouts % 4).toBe(0); // 2 chunks × (1 try + 1 retry) per cycle
    expect(poller.store.errors.every((e) => e === 'Timeout')).toBe(true);
    expect(poller.store.valid.every((v) => v === 0)).toBe(true);
  });

  it('polls coils (FC01) in chunks of up to 2000', async () => {
    const { deps, log } = await rig();
    const poller = new Poller(
      job({ fc: 1, start: 0, count: 2500, maxPerRequest: undefined, intervalMs: 5000 }),
      deps,
    );
    poller.start();
    await vi.advanceTimersByTimeAsync(200);
    await poller.stop();
    expect(log.writes.map((w) => w.count)).toEqual([2000, 500]);
    expect(poller.store.values[0]).toBe(0); // coils[i] = i % 2
    expect(poller.store.values[1]).toBe(1);
    expect(poller.store.values[2499]).toBe(1);
    expect(poller.store.valid.every((v) => v === 1)).toBe(true);
  });

  it('stop() ends the loop, aborts the request in flight and sends nothing more', async () => {
    const { deps, log } = await rig({ latencyMs: 300 });
    const poller = new Poller(job({ count: 500, intervalMs: 100 }), deps);
    poller.start();
    await vi.advanceTimersByTimeAsync(100); // request 1 is in flight
    const sent = log.writes.length;
    const stopped = poller.stop();
    await vi.advanceTimersByTimeAsync(1);
    await stopped;
    expect(poller.running).toBe(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(log.writes.length).toBe(sent);
    poller.start(); // can be restarted
    await vi.advanceTimersByTimeAsync(10);
    expect(poller.running).toBe(true);
    await poller.stop();
  });

  it('stops by itself and reports why when the port is gone', async () => {
    const send = vi.fn(() => Promise.reject(new Error('Not connected')));
    const deps: PollerDeps = {
      now: () => Date.now(),
      sleep: async () => {},
      request: (frame, o) =>
        runExclusive(() =>
          performExchange({ send, onRx: () => () => {} }, modbusRtu, frame, {
            timeoutMs: 50,
            retries: 3,
            signal: o.signal,
            onOutcome: o.onOutcome,
          }),
        ),
    };
    const fatal = vi.fn();
    const poller = new Poller(job(), deps, { onFatal: fatal });
    poller.start();
    await vi.advanceTimersByTimeAsync(10);
    expect(fatal).toHaveBeenCalledWith('Not connected');
    expect(poller.running).toBe(false);
    expect(send).toHaveBeenCalledTimes(1); // not retried, not repeated
    expect(poller.stats.requests).toBe(0);
  });

  it('records exceptions and short responses as chunk errors without stopping', async () => {
    const results: Partial<ExchangeResult>[] = [
      {
        status: 'exception',
        message: 'Exception 02: Illegal Data Address (Read Holding Registers)',
      },
      {
        status: 'ok',
        parsed: {
          valid: true,
          integrityOk: true,
          kind: 'response',
          summary: '',
          fields: { registers: [1, 2] },
          spans: [],
        },
      },
    ];
    let i = 0;
    const deps: PollerDeps = {
      now: () => Date.now(),
      sleep: (ms, signal) =>
        new Promise<void>((r) => (setTimeout(r, ms), signal.addEventListener('abort', () => r()))),
      request: async () => results[i++ % 2] as ExchangeResult,
    };
    const poller = new Poller(job({ count: 4, maxPerRequest: 2, intervalMs: 1000 }), deps);
    poller.start();
    await vi.advanceTimersByTimeAsync(10);
    await poller.stop();
    expect(poller.store.errors[0]).toMatch(/Illegal Data Address/);
    expect([...poller.store.values.subarray(2, 4)]).toEqual([1, 2]);
    expect(poller.store.errors.slice(2)).toEqual([null, null]);
    expect(poller.stats.cycles).toBe(1);
  });
});
