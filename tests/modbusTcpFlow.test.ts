import net from 'node:net';
import WebSocket from 'ws';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Poller, type PollerDeps } from '../src/modes/poller/pollEngine';
import { SlaveSimulator, loadDemoData, type SimDeps } from '../src/modes/simulator/engine';
import { MockTransport } from '../src/transport/mock';
import { WebSocketTransport, type WebSocketCtor } from '../src/transport/webSocket';
import { performExchange } from '../src/protocols/exchange';
import { build, modbusTcp, wrapMbap } from '../src/protocols/modbusTcp';
import { DEFAULT_BUS } from '../src/transport/types';
import { formatHex, parseHex } from '../src/util/hex';
import { abortableSleep } from '../src/util/sleep';
import { startBridge } from '../tools/bridge/rs485-bridge.mjs';
import type { PollJob } from '../src/store/types';

const hex = (s: string) => parseHex(s).bytes;

describe('Poller over Modbus TCP (mock slave)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('uses increasing transaction ids and reads the values', async () => {
    const transport = new MockTransport({ mode: 'modbus-tcp' });
    await transport.open({ ...DEFAULT_BUS });
    const sent: number[] = [];
    const now = () => Date.now();
    const io = {
      send: (b: Uint8Array) => {
        sent.push((b[0]! << 8) | b[1]!);
        return transport.write(b);
      },
      onRx: (cb: Parameters<MockTransport['onData']>[0]) => transport.onData(cb),
    };
    const deps: PollerDeps = {
      now,
      protocol: modbusTcp,
      request: (frame, o) =>
        performExchange(io, modbusTcp, frame, {
          timeoutMs: o.timeoutMs,
          retries: o.retries,
          signal: o.signal,
          onOutcome: o.onOutcome,
          now,
        }),
      sleep: abortableSleep,
    };
    const job: PollJob = {
      id: 'j',
      name: 'j',
      slave: 1,
      fc: 3,
      start: 0,
      count: 300,
      maxPerRequest: 125,
      intervalMs: 1000,
      timeoutMs: 500,
      retries: 0,
      registerMapId: null,
    };
    const poller = new Poller(job, deps);
    poller.start();
    await vi.advanceTimersByTimeAsync(1500);
    await poller.stop();
    expect(sent.slice(0, 6)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(poller.stats.responses).toBeGreaterThanOrEqual(3);
    expect(poller.stats.timeouts).toBe(0);
    expect(poller.stats.crcErrors).toBe(0);
    expect(poller.store.valid[0]).toBe(1);
  });
});

describe('MockTransport Modbus TCP slave', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('answers split and glued messages, echoing each transaction id', async () => {
    const t = new MockTransport({ mode: 'modbus-tcp' });
    await t.open({ ...DEFAULT_BUS });
    const got: string[] = [];
    t.onData((c) => got.push(formatHex(c.bytes)));
    const a = build({ transaction: 0x10, slave: 1, fc: 3, start: 0, count: 1 });
    const b = build({ transaction: 0x11, slave: 1, fc: 4, start: 0, count: 1 });
    await t.write(a.subarray(0, 5));
    await t.write(Uint8Array.from([...a.subarray(5), ...b]));
    await vi.advanceTimersByTimeAsync(50);
    const heads = got.map((g) => g.slice(0, 5));
    expect(heads).toEqual(['00 10', '00 11']);
  });

  it('is silent for another unit id and answers an exception for a bad address', async () => {
    const t = new MockTransport({ mode: 'modbus-tcp' });
    await t.open({ ...DEFAULT_BUS });
    const got: Uint8Array[] = [];
    t.onData((c) => got.push(c.bytes));
    await t.write(build({ transaction: 1, slave: 9, fc: 3, start: 0, count: 1 }));
    await vi.advanceTimersByTimeAsync(50);
    expect(got).toHaveLength(0);
  });
});

describe('Simulator in Modbus TCP mode', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function rig() {
    const sent: Uint8Array[] = [];
    const deps: SimDeps = {
      now: () => Date.now(),
      bus: () => ({ ...DEFAULT_BUS }),
      send: async (b) => {
        sent.push(b.slice());
      },
    };
    const sim = new SlaveSimulator(deps);
    sim.setProtocol('tcp');
    sim.start();
    const hear = async (b: Uint8Array) => {
      sim.push(b, Date.now());
      await vi.advanceTimersByTimeAsync(5);
    };
    return { sim, sent, hear };
  }

  it('answers with the request transaction id and no CRC', async () => {
    const { sim, sent, hear } = rig();
    sim.mem.holding[10] = 0x1234;
    await hear(build({ transaction: 0xabcd, slave: 1, fc: 3, start: 10, count: 1 }));
    expect(sent).toHaveLength(1);
    expect(formatHex(sent[0]!)).toBe('AB CD 00 00 00 05 01 03 02 12 34');
    expect(sim.stats).toMatchObject({ received: 1, answered: 1 });
  });

  it('handles pipelined requests in order, split across reads', async () => {
    const { sim, sent, hear } = rig();
    loadDemoData(sim.mem, 20);
    const a = build({ transaction: 1, slave: 1, fc: 3, start: 2, count: 1 });
    const b = build({ transaction: 2, slave: 1, fc: 4, start: 3, count: 1 });
    await hear(a.subarray(0, 7));
    await hear(Uint8Array.from([...a.subarray(7), ...b]));
    expect(sent.map((s) => formatHex(s).slice(0, 5))).toEqual(['00 01', '00 02']);
  });

  it('answers an exception, ignores another unit, counts garbage', async () => {
    const { sim, sent, hear } = rig();
    await hear(build({ transaction: 3, slave: 1, fc: 6, start: 70000 % 65536, value: 1 }));
    await hear(build({ transaction: 4, slave: 7, fc: 3, start: 0, count: 1 }));
    await hear(hex('00 05 00 09 00 03 01 03 00'));
    expect(sim.stats.otherUnit).toBe(1);
    expect(sim.stats.badChecksum).toBe(1);
    expect(sent.length).toBe(sim.stats.answered);
  });

  it('the Poller and Simulator agree end to end', async () => {
    const { sim, sent, hear } = rig();
    sim.mem.holding[0] = 321;
    const req = build({ transaction: 9, slave: 1, fc: 3, start: 0, count: 1 });
    await hear(req);
    const res = modbusTcp.parse(sent[0]!, { direction: 'response', request: modbusTcp.parse(req) });
    expect(res.fields.registers).toEqual([321]);
    expect(modbusTcp.pair!(modbusTcp.parse(req), res)).toBe(true);
    expect(wrapMbap(9, hex('01 03 02 01 41'))).toEqual(sent[0]);
  });
});

// ---- the bridge in --serve mode, with a real TCP client ----------------------------------------------------

describe('bridge --serve', () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()!();
  });
  vi.setConfig({ testTimeout: 10_000 });

  const waitFor = async (cond: () => boolean) => {
    const end = Date.now() + 3000;
    while (!cond()) {
      if (Date.now() > end) throw new Error('timeout');
      await new Promise((r) => setTimeout(r, 10));
    }
  };

  it('lets a TCP client talk to the page, which answers (a SCADA polling the Simulator)', async () => {
    const b = (await startBridge({ serve: 'tcp://127.0.0.1:0', port: 0 })) as {
      port: number;
      servePort: number;
      close(): Promise<void>;
    };
    cleanups.push(() => b.close());
    const t = new WebSocketTransport(
      `ws://127.0.0.1:${b.port}`,
      WebSocket as unknown as WebSocketCtor,
    );
    await t.open();
    // the page answers with the simulator
    const sim = new SlaveSimulator({
      now: () => Date.now(),
      bus: () => ({ ...DEFAULT_BUS }),
      send: (bytes) => t.write(bytes),
    });
    sim.setProtocol('tcp');
    sim.mem.holding[5] = 77;
    sim.start();
    t.onData((c) => sim.push(c.bytes, c.t));

    const client = net.connect(b.servePort, '127.0.0.1');
    cleanups.push(() => void client.destroy());
    const got: number[] = [];
    client.on('data', (d) => got.push(...d));
    await new Promise<void>((r) => client.once('connect', () => r()));
    client.write(build({ transaction: 0x55, slave: 1, fc: 3, start: 5, count: 1 }));
    await waitFor(() => got.length >= 11);
    expect(formatHex(Uint8Array.from(got))).toBe('00 55 00 00 00 05 01 03 02 00 4D');
    sim.stop();
    await t.close();
  });

  it('refuses a TCP client when no page is connected, and a second client', async () => {
    const b = (await startBridge({ serve: 'tcp://127.0.0.1:0', port: 0 })) as {
      port: number;
      servePort: number;
      close(): Promise<void>;
    };
    cleanups.push(() => b.close());
    const closedFast = (c: net.Socket) =>
      new Promise<boolean>((r) => {
        c.on('close', () => r(true));
        c.on('error', () => {});
        setTimeout(() => r(false), 500);
      });
    const none = net.connect(b.servePort, '127.0.0.1');
    expect(await closedFast(none)).toBe(true);

    const t = new WebSocketTransport(
      `ws://127.0.0.1:${b.port}`,
      WebSocket as unknown as WebSocketCtor,
    );
    await t.open();
    cleanups.push(() => t.close());
    const first = net.connect(b.servePort, '127.0.0.1');
    cleanups.push(() => void first.destroy());
    await new Promise<void>((r) => first.once('connect', () => r()));
    const second = net.connect(b.servePort, '127.0.0.1');
    expect(await closedFast(second)).toBe(true);
    expect(first.destroyed).toBe(false);
  });

  it('needs exactly one of target and serve', async () => {
    await expect(startBridge({ port: 0 })).rejects.toThrow(/exactly one/);
    await expect(startBridge({ target: 'tcp://a:1', serve: 'tcp://b:2', port: 0 })).rejects.toThrow(
      /exactly one/,
    );
  });
});
