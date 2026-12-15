import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SlaveSimulator,
  generatorValue,
  loadDemoData,
  type GeneratorSpec,
  type SimDeps,
} from '../src/modes/simulator/engine';
import { DemoMaster, MASTER_SCRIPT } from '../src/transport/busTraffic';
import { MockTransport } from '../src/transport/mock';
import { aduToAscii, asciiToRtu, modbusAscii, rtuToAscii } from '../src/protocols/modbusAscii';
import { modbusRtu } from '../src/protocols/modbusRtu';
import { DEFAULT_BUS } from '../src/transport/types';
import { appendChecksum } from '../src/crc';
import { formatHex, parseHex } from '../src/util/hex';

const F = (hex: string) => appendChecksum(parseHex(hex).bytes, 'crc16-modbus');
const H = (b: Uint8Array) => formatHex(b);
const text = (b: Uint8Array) => String.fromCharCode(...b);
const bytes = (s: string) => Uint8Array.from(Array.from(s, (c) => c.charCodeAt(0)));

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function rig(opts: { sendDelayMs?: number } = {}) {
  const sent: Array<{ t: number; bytes: Uint8Array }> = [];
  let active = 0;
  let maxActive = 0;
  const deps: SimDeps = {
    now: () => Date.now(),
    bus: () => ({ ...DEFAULT_BUS }),
    send: async (b) => {
      active++;
      maxActive = Math.max(maxActive, active);
      if (opts.sendDelayMs) await new Promise((r) => setTimeout(r, opts.sendDelayMs));
      sent.push({ t: Date.now(), bytes: b.slice() });
      active--;
    },
  };
  const sim = new SlaveSimulator(deps);
  sim.start();
  /** Feed a frame the way an adapter delivers it, then let silence end the frame and the reply go out. */
  const hear = async (b: Uint8Array, chunks = 1) => {
    const size = Math.ceil(b.length / chunks);
    for (let o = 0; o < b.length; o += size) {
      sim.push(b.slice(o, o + size), Date.now());
      await vi.advanceTimersByTimeAsync(1);
    }
    await vi.advanceTimersByTimeAsync(30);
  };
  return { sim, sent, hear, max: () => maxActive };
}

describe('SlaveSimulator (RTU)', () => {
  it('answers a read from its register memory, in the right format', async () => {
    const { sim, sent, hear } = rig();
    sim.mem.holding[10] = 0x1234;
    sim.mem.holding[11] = 0xabcd;
    await hear(F('01 03 00 0A 00 02'));
    expect(sent).toHaveLength(1);
    expect(H(sent[0]!.bytes)).toBe(H(F('01 03 04 12 34 AB CD')));
    expect(sim.stats).toMatchObject({ received: 1, answered: 1, exceptions: 0 });
  });

  it('reads all four tables', async () => {
    const { sim, sent, hear } = rig();
    sim.mem.input[3] = 7;
    sim.mem.coils[1] = 1;
    sim.mem.discrete[0] = 1;
    await hear(F('01 04 00 03 00 01'));
    await hear(F('01 01 00 00 00 08'));
    await hear(F('01 02 00 00 00 01'));
    expect(sent.map((s) => H(s.bytes))).toEqual([
      H(F('01 04 02 00 07')),
      H(F('01 01 01 02')),
      H(F('01 02 01 01')),
    ]);
  });

  it('writes change the memory and are echoed back; a later read sees them', async () => {
    const { sim, sent, hear } = rig();
    await hear(F('01 06 00 05 12 34'));
    await hear(F('01 10 00 10 00 02 04 00 0A 01 02'));
    await hear(F('01 05 00 0C FF 00'));
    expect(sim.mem.holding[5]).toBe(0x1234);
    expect([sim.mem.holding[16], sim.mem.holding[17]]).toEqual([10, 0x0102]);
    expect(sim.mem.coils[12]).toBe(1);
    expect(H(sent[0]!.bytes)).toBe(H(F('01 06 00 05 12 34')));
    await hear(F('01 03 00 05 00 01'));
    expect(H(sent.at(-1)!.bytes)).toBe(H(F('01 03 02 12 34')));
  });

  it('answers exceptions for what it cannot do, and counts them', async () => {
    const { sim, sent, hear } = rig();
    await hear(F('01 2B 00')); // unsupported function
    await hear(F('01 03 FF FF 00 02')); // address past the end
    await hear(F('01 03 00 00 00 00')); // quantity 0
    expect(sent.map((s) => H(s.bytes))).toEqual([
      H(F('01 AB 01')),
      H(F('01 83 02')),
      H(F('01 83 03')),
    ]);
    expect(sim.stats.exceptions).toBe(3);
  });

  it('ignores frames for other units, bad CRCs and noise; broadcasts execute without an answer', async () => {
    const { sim, sent, hear } = rig();
    await hear(F('02 03 00 00 00 01'));
    const bad = F('01 03 00 00 00 01');
    bad[bad.length - 1] = bad[bad.length - 1]! ^ 0xff;
    await hear(bad);
    await hear(Uint8Array.of(0x55, 0xaa));
    await hear(F('00 06 00 07 00 2A'));
    expect(sent).toEqual([]);
    expect(sim.mem.holding[7]).toBe(42);
    expect(sim.stats).toMatchObject({ otherUnit: 1, badChecksum: 1, broadcasts: 1, answered: 0 });
  });

  it('the unit address can be changed', async () => {
    const { sim, sent, hear } = rig();
    sim.setUnit(7);
    await hear(F('01 03 00 00 00 01'));
    expect(sent).toHaveLength(0);
    await hear(F('07 03 00 00 00 01'));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.bytes[0]).toBe(7);
    sim.setUnit(999);
    expect(sim.unit).toBe(247);
    sim.setUnit(0);
    expect(sim.unit).toBe(1);
  });

  it('a request that arrives in pieces (within the silence gap) is one request', async () => {
    const { sent, hear } = rig();
    await hear(F('01 03 00 00 00 03'), 4);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.bytes).toHaveLength(11);
  });

  it('waits the turnaround before replying (at least 2 ms, 3.5 characters)', async () => {
    const { sim, sent } = rig();
    sim.push(F('01 03 00 00 00 01'), Date.now());
    const t0 = Date.now();
    await vi.advanceTimersByTimeAsync(5); // gap ≈ 5.15 ms ends the frame...
    await vi.advanceTimersByTimeAsync(20);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.t - t0).toBeGreaterThanOrEqual(2 + 5);
  });

  it('replies go out one at a time, in request order, even if sending is slow', async () => {
    const { sent, hear, max } = rig({ sendDelayMs: 40 });
    await hear(F('01 03 00 00 00 01'));
    await hear(F('01 03 00 01 00 01'));
    await hear(F('01 03 00 02 00 01'));
    await vi.advanceTimersByTimeAsync(500);
    expect(sent).toHaveLength(3);
    expect(max()).toBe(1); // never two transmissions at once
    expect(sent.map((s) => s.bytes[4])).toEqual([0, 0, 0]);
    expect(sent.every((s, i) => i === 0 || s.t >= sent[i - 1]!.t)).toBe(true);
  });

  it('an adapter that echoes our reply does not make us answer our own answer', async () => {
    const { sim, sent, hear } = rig();
    await hear(F('01 03 00 00 00 01'));
    expect(sent).toHaveLength(1);
    await hear(sent[0]!.bytes); // the echo comes back
    expect(sent).toHaveLength(1);
    expect(sim.stats.echoes).toBe(1);
    await hear(F('01 03 00 00 00 01')); // a genuine repeat of the request is still answered
    expect(sent).toHaveLength(2);
  });

  it('does nothing while stopped; stop() drops pending replies; stats and log can be reset', async () => {
    const { sim, sent, hear } = rig();
    sim.stop();
    await hear(F('01 03 00 00 00 01'));
    expect(sent).toEqual([]);
    sim.start();
    sim.push(F('01 03 00 00 00 01'), Date.now());
    await vi.advanceTimersByTimeAsync(6); // frame found, reply scheduled
    sim.stop();
    await vi.advanceTimersByTimeAsync(100);
    expect(sent).toEqual([]);
    sim.start();
    await hear(F('01 03 00 00 00 01'));
    expect(sim.log.length).toBeGreaterThan(0);
    sim.resetStats();
    expect(sim.stats.received).toBe(0);
    expect(sim.log.length).toBe(0);
  });

  it('keeps a log of requests and what was answered', async () => {
    const { sim, hear } = rig();
    await hear(F('01 03 00 00 00 02'));
    await hear(F('00 06 00 01 00 01'));
    await hear(F('01 03 FF FF 00 02'));
    const entries = sim.log.toArray();
    expect(entries.map((e) => e.request)).toEqual([
      'Read Holding Registers: start 0, count 2',
      'Write Single Register: register 1 = 1',
      'Read Holding Registers: start 65535, count 2',
    ]);
    expect(entries[0]!.response).toMatch(/Read Holding Registers: 2 registers/);
    expect(entries[1]!.response).toMatch(/broadcast/);
    expect(entries[2]!.response).toMatch(/Exception 02: Illegal Data Address/);
  });

  it('a failing transmit is logged and does not stop the simulator', async () => {
    let n = 0;
    const sim = new SlaveSimulator({
      now: () => Date.now(),
      bus: () => ({ ...DEFAULT_BUS }),
      send: async () => {
        if (++n === 1) throw new Error('Port is read-only (Sniffer is active)');
      },
    });
    sim.start();
    sim.push(F('01 03 00 00 00 01'), Date.now());
    await vi.advanceTimersByTimeAsync(40);
    sim.push(F('01 03 00 00 00 01'), Date.now() + 100);
    await vi.advanceTimersByTimeAsync(200);
    expect(sim.log.toArray()[0]!.response).toMatch(/send failed: Port is read-only/);
    expect(sim.stats.answered).toBe(1);
  });
});

describe('SlaveSimulator (ASCII)', () => {
  it('answers a request line with an ASCII response (LRC, CR LF), also when it arrives in pieces and after noise', async () => {
    const { sim, sent, hear } = rig();
    sim.setProtocol('ascii');
    sim.mem.holding[0] = 0x0102;
    const req = modbusAscii.build({ slave: 1, fc: 3, start: 0, count: 1 });
    await hear(Uint8Array.from([0x00, 0xff, ...req.slice(0, 6)]));
    await hear(req.slice(6));
    expect(sent).toHaveLength(1);
    const reply = text(sent[0]!.bytes);
    expect(reply).toBe(':0103020102F7\r\n'); // 01+03+02+01+02 = 0x09 → LRC 0xF7
    expect(modbusAscii.parse(sent[0]!.bytes, { direction: 'response' }).valid).toBe(true);
  });

  it('ignores a bad LRC and other units; writes work', async () => {
    const { sim, sent, hear } = rig();
    sim.setProtocol('ascii');
    await hear(bytes(':010300000001FC\r\n')); // LRC should be FB
    await hear(modbusAscii.build({ slave: 2, fc: 3, start: 0, count: 1 }));
    expect(sent).toEqual([]);
    expect(sim.stats).toMatchObject({ badChecksum: 1, otherUnit: 1 });
    await hear(modbusAscii.build({ slave: 1, fc: 6, start: 9, value: 77 }));
    expect(sim.mem.holding[9]).toBe(77);
    expect(text(sent[0]!.bytes)).toMatch(/^:0106/);
  });

  it('switching protocol drops half-collected frames', async () => {
    const { sim, sent, hear } = rig();
    sim.setProtocol('ascii');
    sim.push(bytes(':0103'), Date.now());
    sim.setProtocol('rtu');
    sim.setProtocol('ascii');
    await hear(modbusAscii.build({ slave: 1, fc: 3, start: 0, count: 1 }));
    expect(sent).toHaveLength(1);
    expect(rtuToAscii(F('01 03 02 00 00')).length).toBeGreaterThan(0);
    expect(asciiToRtu(aduToAscii(hex('01 03 00 00 00 01')))).not.toBeNull();
  });
});
const hex = (s: string) => parseHex(s).bytes;

describe('generated registers', () => {
  const g = (p: Partial<GeneratorSpec>): GeneratorSpec => ({
    table: 'holding',
    addr: 0,
    kind: 'sine',
    min: 0,
    max: 100,
    periodS: 10,
    ...p,
  });

  it('sine, ramp, counter and random produce the documented shapes', () => {
    expect(generatorValue(g({}), 0)).toBeCloseTo(50, 6);
    expect(generatorValue(g({}), 2.5)).toBeCloseTo(100, 6); // quarter period = peak
    expect(generatorValue(g({}), 7.5)).toBeCloseTo(0, 6);
    expect(generatorValue(g({ kind: 'ramp' }), 0)).toBe(0);
    expect(generatorValue(g({ kind: 'ramp' }), 5)).toBe(50);
    expect(generatorValue(g({ kind: 'ramp' }), 10)).toBe(0); // wraps
    expect(generatorValue(g({ kind: 'counter', min: 10, max: 12, periodS: 2 }), 0)).toBe(10);
    expect(generatorValue(g({ kind: 'counter', min: 10, max: 12, periodS: 2 }), 2)).toBe(11);
    expect(generatorValue(g({ kind: 'counter', min: 10, max: 12, periodS: 2 }), 6)).toBe(10); // 0,1,2 then wraps
    for (let i = 0; i < 50; i++) {
      const v = generatorValue(g({ kind: 'random', min: 5, max: 9 }), 0);
      expect(v >= 5 && v <= 9).toBe(true);
    }
    expect(generatorValue(g({ periodS: 0 }), 1)).toBeDefined(); // a zero period does not divide by zero
  });

  it('a generated register changes between reads; replacing the list removes the old ones; a write detaches it', async () => {
    vi.setSystemTime(1_000_000); // a ramp wraps with the clock: pin it so the test is deterministic
    const { sim, sent, hear } = rig();
    sim.setGenerators([
      g({ addr: 3, kind: 'ramp', min: 0, max: 1000, periodS: 10 }),
      g({ table: 'input', addr: 0, kind: 'counter', min: 100, max: 200, periodS: 1 }),
    ]);
    await hear(F('01 03 00 03 00 01'));
    await vi.advanceTimersByTimeAsync(2000);
    await hear(F('01 03 00 03 00 01'));
    const v = (i: number) => (sent[i]!.bytes[3]! << 8) | sent[i]!.bytes[4]!;
    expect(v(1)).toBeGreaterThan(v(0));
    await hear(F('01 04 00 00 00 01'));
    expect((sent[2]!.bytes[3]! << 8) | sent[2]!.bytes[4]!).toBeGreaterThanOrEqual(100);
    sim.setGenerators([]);
    sim.mem.holding[3] = 5;
    await hear(F('01 03 00 03 00 01'));
    expect(v(3)).toBe(5);
    sim.setGenerators([g({ addr: 3, kind: 'ramp', min: 500, max: 600 })]);
    await hear(F('01 06 00 03 00 09')); // writing the register replaces the generated value
    await hear(F('01 03 00 03 00 01'));
    expect(v(5)).toBe(9);
  });

  it('loadDemoData fills a recognisable pattern', () => {
    const { sim } = rig();
    loadDemoData(sim.mem, 50);
    expect([sim.mem.holding[7], sim.mem.input[7], sim.mem.coils[7], sim.mem.discrete[6]]).toEqual([
      7, 1007, 1, 1,
    ]);
    expect(sim.mem.holding[50]).toBe(0);
  });
});

describe('a master polling the simulator (closed loop)', () => {
  it('every request addressed to us gets a valid answer; the request for another unit gets none', async () => {
    const { sim, sent } = rig();
    loadDemoData(sim.mem);
    const requests: Uint8Array[] = [];
    const master = new DemoMaster(
      (b) => {
        requests.push(b);
        sim.push(b, Date.now());
      },
      { periodMs: 100 },
    );
    master.start();
    await vi.advanceTimersByTimeAsync(100 * MASTER_SCRIPT.length + 50);
    master.stop();
    expect(requests).toHaveLength(MASTER_SCRIPT.length);
    const forUs = requests.filter((r) => r[0] === 1);
    expect(sent).toHaveLength(forUs.length);
    sent.forEach((s, i) => {
      const req = modbusRtu.parse(forUs[i]!, { direction: 'request' });
      const res = modbusRtu.parse(s.bytes, { direction: 'response', request: req });
      expect(modbusRtu.checkIntegrity(s.bytes)).toBe(true);
      expect(modbusRtu.pair!(req, res)).toBe(true);
    });
    expect(sim.stats.otherUnit).toBe(1);
    expect(sim.stats.exceptions).toBe(1); // the read at address 65535
    expect(master.count).toBe(MASTER_SCRIPT.length);
  });

  it('the Demo "master" port delivers the same polling as received bytes and records our answers', async () => {
    const t = new MockTransport({ mode: 'master' });
    const rx: number[] = [];
    t.onData((c) => rx.push(c.bytes[0]!));
    await t.open({ ...DEFAULT_BUS });
    await vi.advanceTimersByTimeAsync(1600);
    expect(rx.length).toBe(3);
    expect(t.label).toBe('Demo (master polling you)');
    await t.write(Uint8Array.of(1, 2, 3));
    expect(t.written).toHaveLength(1);
    await t.close();
    const n = rx.length;
    await vi.advanceTimersByTimeAsync(3000);
    expect(rx.length).toBe(n); // stops when closed
  });
});
