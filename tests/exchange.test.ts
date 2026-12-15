import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MockTransport } from '../src/transport/mock';
import { ModbusSlaveSim } from '../src/transport/modbusSlaveSim';
import { performExchange, type ExchangeIO } from '../src/protocols/exchange';
import { modbusRtu } from '../src/protocols/modbusRtu';
import { DEFAULT_BUS } from '../src/transport/types';
import { appendChecksum } from '../src/crc';
import { formatHex, parseHex } from '../src/util/hex';

const frame = (hex: string) => appendChecksum(parseHex(hex).bytes, 'crc16-modbus');
const now = () => Date.now();

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

async function setup(opts: ConstructorParameters<typeof MockTransport>[0] = {}) {
  const t = new MockTransport({ mode: 'modbus', latencyMs: 5, now, ...opts });
  await t.open({ ...DEFAULT_BUS });
  const io: ExchangeIO = { send: (b) => t.write(b), onRx: (cb) => t.onData(cb) };
  return { t, io };
}

/** Run an exchange while advancing fake time until it settles. */
async function run<T>(p: Promise<T>, ms = 10_000): Promise<T> {
  let settled = false;
  void p.finally(() => (settled = true));
  for (let i = 0; i < ms && !settled; i += 10) await vi.advanceTimersByTimeAsync(10);
  return p;
}

const ex = (
  io: ExchangeIO,
  req: Uint8Array,
  o: Partial<Parameters<typeof performExchange>[3]> = {},
) => performExchange(io, modbusRtu, req, { timeoutMs: 200, retries: 0, now, ...o });

describe('performExchange', () => {
  it('returns the decoded response for a read', async () => {
    const { io } = await setup();
    const r = await run(ex(io, frame('01 03 00 0A 00 02')));
    expect(r.status).toBe('ok');
    expect(r.attempts).toBe(1);
    expect(formatHex(r.response!)).toBe(formatHex(frame('01 03 04 00 0A 00 0B')));
    expect(r.parsed!.fields.registers).toEqual([10, 11]);
    expect(r.parsed!.fields.startAddress).toBe(10);
    expect(r.parsed!.fields.table).toBe('holding');
    expect(r.elapsedMs).toBeGreaterThanOrEqual(5);
  });

  it('reports an exception response (and does not retry it)', async () => {
    const { io, t } = await setup();
    const r = await run(ex(io, frame('01 03 FF FF 00 02'), { retries: 3 }));
    expect(r.status).toBe('exception');
    expect(r.attempts).toBe(1);
    expect(r.parsed!.fields.exceptionCode).toBe(2);
    expect(r.message).toMatch(/Illegal Data Address/);
    expect(t.written).toHaveLength(1);
  });

  it('times out when nobody answers, and retries the configured number of times', async () => {
    const { io, t } = await setup();
    const attempts: number[] = [];
    const r = await run(
      ex(io, frame('09 03 00 00 00 01'), { retries: 2, onAttempt: (n) => attempts.push(n) }),
    ); // unit 9 does not exist
    expect(r.status).toBe('timeout');
    expect(r.attempts).toBe(3);
    expect(attempts).toEqual([1, 2, 3]);
    expect(t.written).toHaveLength(3);
    expect(r.message).toMatch(/no response within 200 ms/);
  });

  it('succeeds on a retry after a lost first response', async () => {
    const { io, t } = await setup();
    let calls = 0;
    const flaky: ExchangeIO = {
      send: (b) => (++calls === 1 ? Promise.resolve() : t.write(b)), // first request never reaches the slave
      onRx: io.onRx,
    };
    const r = await run(ex(flaky, frame('01 03 00 00 00 01'), { retries: 1 }));
    expect(r.status).toBe('ok');
    expect(r.attempts).toBe(2);
  });

  it('flags a corrupted response as a CRC error and retries', async () => {
    const { t, io } = await setup();
    const slave = t.slave;
    const bad: ExchangeIO = {
      send: async (b) => {
        const resp = slave.handle(b)!;
        resp[resp.length - 1] = ~resp[resp.length - 1]! & 0xff;
        t.inject(resp);
      },
      onRx: io.onRx,
    };
    const r = await run(ex(bad, frame('01 03 00 00 00 01'), { retries: 1 }));
    expect(r.status).toBe('crc');
    expect(r.attempts).toBe(2);
    expect(r.parsed!.integrityOk).toBe(false);
  });

  it('assembles a response that arrives one byte at a time', async () => {
    const { io } = await setup({ chunkSize: 1 });
    const r = await run(ex(io, frame('01 03 00 00 00 03')));
    expect(r.status).toBe('ok');
    expect(r.parsed!.fields.registers).toHaveLength(3);
  });

  it('reports an incomplete response on timeout', async () => {
    const { io, t } = await setup();
    const partial: ExchangeIO = {
      send: async (b) => t.inject(t.slave.handle(b)!.slice(0, 4)),
      onRx: io.onRx,
    };
    const r = await run(ex(partial, frame('01 03 00 00 00 03')));
    expect(r.status).toBe('timeout');
    expect(r.message).toMatch(/incomplete response \(4 bytes/);
  });

  it('rejects a response from a different slave as a mismatch', async () => {
    const { io, t } = await setup();
    const other: ExchangeIO = {
      send: async () => t.inject(frame('02 03 02 00 01')),
      onRx: io.onRx,
    };
    const r = await run(ex(other, frame('01 03 00 00 00 01')));
    expect(r.status).toBe('mismatch');
  });

  it('write responses (FC06/FC10) echo the request', async () => {
    const { io, t } = await setup();
    const r6 = await run(ex(io, frame('01 06 00 05 12 34')));
    expect(r6.status).toBe('ok');
    expect(t.slave.holding[5]).toBe(0x1234);
    const r16 = await run(ex(io, frame('01 10 00 10 00 02 04 00 01 00 02')));
    expect(r16.status).toBe('ok');
    expect(r16.parsed!.fields).toMatchObject({ start: 16, count: 2 });
  });

  it('strips an echoed request when asked, and fails without it', async () => {
    const { t } = await setup();
    const echoing: ExchangeIO = {
      send: async (b) => {
        t.inject(b); // adapter echo
        const resp = t.slave.handle(b);
        if (resp) t.inject(resp);
      },
      onRx: (cb) => t.onData(cb),
    };
    const req = frame('01 03 00 00 00 01');
    const good = await run(ex(echoing, req, { stripEcho: true }));
    expect(good.status).toBe('ok');
    expect(good.parsed!.fields.registers).toHaveLength(1);
    const bad = await run(ex(echoing, req, { stripEcho: false }));
    expect(bad.status).not.toBe('ok');
  });

  it('copes with an echo split across chunks', async () => {
    const { t } = await setup();
    const echoing: ExchangeIO = {
      send: async (b) => {
        t.inject(b.slice(0, 3));
        t.inject(b.slice(3));
        t.inject(t.slave.handle(b)!);
      },
      onRx: (cb) => t.onData(cb),
    };
    const r = await run(ex(echoing, frame('01 03 00 00 00 01'), { stripEcho: true }));
    expect(r.status).toBe('ok');
  });

  it('a broadcast is sent but not awaited', async () => {
    const { io, t } = await setup();
    const r = await run(ex(io, frame('00 06 00 07 00 2A')));
    expect(r.status).toBe('broadcast');
    expect(t.slave.holding[7]).toBe(42);
  });

  it('uses the silence gap to end a response of unknown length (custom function code)', async () => {
    const { t } = await setup();
    const custom: ExchangeIO = {
      send: async () => {
        t.inject(frame('01 41 DE AD'));
      },
      onRx: (cb) => t.onData(cb),
    };
    const r = await run(ex(custom, frame('01 41 01'), { gapMs: 5 }));
    expect(r.status).toBe('ok');
    expect(formatHex(r.response!)).toBe(formatHex(frame('01 41 DE AD')));
  });

  it('can be cancelled', async () => {
    const { io } = await setup();
    const ac = new AbortController();
    const p = ex(io, frame('09 03 00 00 00 01'), {
      timeoutMs: 5000,
      retries: 3,
      signal: ac.signal,
    });
    await vi.advanceTimersByTimeAsync(50);
    ac.abort();
    const r = await run(p);
    expect(r.status).toBe('aborted');
    expect(r.attempts).toBe(1);
  });

  it('turns a send failure into an error result instead of throwing', async () => {
    const io: ExchangeIO = {
      send: () => Promise.reject(new Error('Not connected')),
      onRx: () => () => {},
    };
    const r = await run(ex(io, frame('01 03 00 00 00 01'), { retries: 2 }));
    expect(r.status).toBe('error');
    expect(r.attempts).toBe(1);
    expect(r.message).toBe('Not connected');
  });

  it('adds the transmit time to the timeout (slow baud rates)', async () => {
    const { io } = await setup({ latencyMs: 300 });
    const early = await run(ex(io, frame('01 03 00 00 00 01'), { timeoutMs: 100 }));
    expect(early.status).toBe('timeout');
    const ok = await run(ex(io, frame('01 03 00 00 00 01'), { timeoutMs: 100, txTimeMs: 400 }));
    expect(ok.status).toBe('ok');
  });

  it('waits via beforeAttempt before every attempt', async () => {
    const { io } = await setup();
    const before = vi.fn(async () => {});
    await run(ex(io, frame('09 03 00 00 00 01'), { retries: 1, beforeAttempt: before }));
    expect(before).toHaveBeenCalledTimes(2);
  });
});

describe('ModbusSlaveSim vs plugin', () => {
  it('every response from the slave parses valid', () => {
    const slave = new ModbusSlaveSim({ demoData: false });
    for (const hex of [
      '01 01 00 00 00 08',
      '01 02 00 00 00 08',
      '01 03 00 00 00 02',
      '01 04 00 00 00 02',
    ]) {
      const req = frame(hex);
      const res = slave.handle(req)!;
      const parsed = modbusRtu.parse(res, {
        direction: 'response',
        request: modbusRtu.parse(req, { direction: 'request' }),
      });
      expect(parsed.valid, hex).toBe(true);
    }
  });
});
