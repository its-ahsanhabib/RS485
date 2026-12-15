import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dnp3 } from '../src/protocols/dnp3';
import { buildLinkFrame, parseLinkFrame } from '../src/protocols/dnp3/link';
import { packAppControl, segmentFragment } from '../src/protocols/dnp3/application';
import { Dnp3Outstation } from '../src/transport/dnp3Outstation';
import { Dnp3Receiver, type ReceivedFragment } from '../src/modes/dnp3/receiver';
import { performDnp3Exchange } from '../src/modes/dnp3/exchange';
import {
  Dnp3Master,
  defaultMasterConfig,
  validateMasterConfig,
  MIN_EVENT_GAP_MS,
  type MasterConfig,
  type MasterDeps,
} from '../src/modes/dnp3/master';
import type { ExchangeIO } from '../src/protocols/exchange';
import { abortableSleep } from '../src/util/sleep';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
});
afterEach(() => vi.useRealTimers());

const req = (fields: Record<string, unknown>) =>
  dnp3.build({ dest: 10, src: 1, seq: 0, ...fields });

function receive(bytes: Uint8Array): ReceivedFragment[] {
  const out: ReceivedFragment[] = [];
  new Dnp3Receiver((f) => out.push(f)).push(bytes);
  return out;
}
/** The first complete fragment the outstation answers with. */
function ask(o: Dnp3Outstation, fields: Record<string, unknown>) {
  const res = o.handle(req(fields));
  expect(res).not.toBeNull();
  return receive(res!)[0]!;
}
const flat = (f: ReceivedFragment) =>
  f.app.objects.blocks.map(
    (b) =>
      `g${b.group}v${b.variation} ${b.range} ${b.points.map((p) => `${p.index}=${p.value}`).join(',')}`,
  );

describe('outstation: static data', () => {
  it('class 0 returns every point; the restart bit is set until the master clears it', () => {
    const o = new Dnp3Outstation({ binaryCount: 3, analogCount: 2, counterCount: 1 });
    o.setBinary(1, true);
    o.analog[0] = 1234;
    o.analog[1] = -50;
    o.counters[0] = 99;
    const f = ask(o, { message: 1 });
    expect(flat(f)).toEqual([
      'g1v2 0..2 0=OFF,1=ON,2=OFF',
      'g30v1 0..1 0=1234,1=-50',
      'g20v1 0..0 0=99',
    ]);
    expect(f.app.iin![0] & 0x80).toBe(0x80);
    // clear the restart bit: WRITE g80v1 index 7 = 0
    o.handle(req({ message: 18, function: 2, objects: '50 01 00 07 07 00' }));
    expect(ask(o, { message: 1 }).app.iin![0] & 0x80).toBe(0);
  });
  it('reads a range, a count, and honours the requested variation', () => {
    const o = new Dnp3Outstation({ analogCount: 6 });
    o.analog.splice(0, 6, 10, 20, 30, 40, 50, 60);
    expect(flat(ask(o, { message: 18, function: 1, objects: '1E 01 00 02 04' }))).toEqual([
      'g30v1 2..4 2=30,3=40,4=50',
    ]);
    expect(flat(ask(o, { message: 18, function: 1, objects: '1E 02 07 02' }))).toEqual([
      'g30v2 0..1 0=10,1=20',
    ]);
    expect(flat(ask(o, { message: 18, function: 1, objects: '1E 04 06' }))[0]).toContain('g30v4');
  });
  it('16-bit variations clamp and flag over-range', () => {
    const o = new Dnp3Outstation({ analogCount: 1 });
    o.analog[0] = 70000;
    const f = ask(o, { message: 18, function: 1, objects: '1E 02 06' });
    expect(f.app.objects.blocks[0]!.points[0]).toMatchObject({ value: 32767, flags: 0x21 });
  });
  it('asks for something outside the database: parameter error; unknown group: object unknown', () => {
    const o = new Dnp3Outstation({ binaryCount: 2 });
    expect(ask(o, { message: 18, function: 1, objects: '01 02 00 00 05' }).app.iin![1] & 0x04).toBe(
      0x04,
    );
    expect(ask(o, { message: 18, function: 1, objects: '63 01 06' }).app.iin![1] & 0x02).toBe(0x02);
    expect(o.stats.errors).toBe(2);
  });
  it('unsupported functions set IIN2 bit 0, broadcasts and other addresses get no answer', () => {
    const o = new Dnp3Outstation();
    expect(ask(o, { message: 18, function: 3, objects: '' }).app.iin![1] & 0x01).toBe(1);
    expect(o.handle(dnp3.build({ dest: 65535, src: 1, message: 1 }))).toBeNull();
    expect(o.handle(dnp3.build({ dest: 11, src: 1, message: 1 }))).toBeNull();
  });
  it('a big database is split into several link frames and still reassembles', () => {
    const o = new Dnp3Outstation({ binaryCount: 100, analogCount: 100, counterCount: 100 });
    o.analog.fill(123456);
    const bytes = o.handle(req({ message: 1 }))!;
    expect(bytes.length).toBeGreaterThan(1000);
    const frag = receive(bytes);
    expect(frag).toHaveLength(1);
    expect(frag[0]!.segments).toBeGreaterThan(4);
    expect(frag[0]!.app.objects.problem).toBeUndefined();
    expect(frag[0]!.app.objects.blocks[1]!.points).toHaveLength(100);
  });
});

describe('outstation: events', () => {
  it("a change becomes an event of the point kind's class, reported in the IIN until confirmed", () => {
    const o = new Dnp3Outstation({ binaryCount: 2, analogCount: 2, counterCount: 1 });
    o.restart = false;
    o.setBinary(0, true);
    o.setAnalog(1, 500);
    o.setCounter(0, 7);
    expect(o.pendingEvents()).toEqual({ 1: 1, 2: 1, 3: 1 });
    const poll = ask(o, { message: 18, function: 1, objects: '3C 02 06' }); // class 1
    expect(poll.app.iin![0] & 0x0e).toBe(0x0e);
    expect(poll.app.control.con).toBe(true);
    expect(flat(poll)).toEqual(['g2v2 count 1 0=ON']);
    expect(poll.app.objects.blocks[0]!.qualifier).toBe(0x28);
    // not confirmed: still there on the next read
    expect(flat(ask(o, { message: 18, function: 1, objects: '3C 02 06' }))).toEqual([
      'g2v2 count 1 0=ON',
    ]);
    o.handle(req({ message: 9, seq: 7 })); // a CONFIRM for some other response
    expect(o.pendingEvents()[1]).toBe(1);
    o.handle(req({ message: 9, seq: poll.app.control.seq }));
    expect(o.pendingEvents()[1]).toBe(0);
  });
  it('CONFIRM with the right sequence number releases the events', () => {
    const o = new Dnp3Outstation({ binaryCount: 1, analogCount: 1, counterCount: 1 });
    o.setBinary(0, true);
    o.setAnalog(0, 12);
    const f = ask(o, { message: 18, function: 1, objects: '3C 02 06 3C 03 06', seq: 5 });
    expect(flat(f)).toEqual(['g2v2 count 1 0=ON', 'g32v3 count 1 0=12']);
    o.handle(req({ message: 9, seq: 4 })); // wrong
    expect(o.pendingEvents()).toEqual({ 1: 1, 2: 1, 3: 0 });
    o.handle(req({ message: 9, seq: 5 }));
    expect(o.pendingEvents()).toEqual({ 1: 0, 2: 0, 3: 0 });
    expect(o.stats.eventsConfirmed).toBe(2);
    expect(ask(o, { message: 1 }).app.iin![0] & 0x0e).toBe(0);
  });
  it('analog deadband, event class 0 and the overflow bit', () => {
    const o = new Dnp3Outstation({
      analogCount: 1,
      binaryCount: 1,
      maxEvents: 3,
      classes: { counter: 0 },
      counterCount: 1,
    });
    o.analogDeadband = 10;
    o.setAnalog(0, 5); // within the deadband of 0: no event
    expect(o.pendingEvents()[2]).toBe(0);
    o.setAnalog(0, 50);
    expect(o.pendingEvents()[2]).toBe(1);
    o.setCounter(0, 3); // class 0: never an event
    expect(o.stats.eventsGenerated).toBe(1);
    for (let i = 0; i < 6; i++) o.setBinary(0, i % 2 === 0);
    expect(o.stats.eventsDropped).toBeGreaterThan(0);
    expect(ask(o, { message: 1 }).app.iin![1] & 0x08).toBe(0x08);
  });
  it('reading an event group directly returns its events of any class', () => {
    const o = new Dnp3Outstation({ analogCount: 1, classes: { analog: 3 } });
    o.setAnalog(0, 9);
    expect(flat(ask(o, { message: 18, function: 1, objects: '20 00 06' }))).toEqual([
      'g32v3 count 1 0=9',
    ]);
  });
  it('shrinking a table drops the events of the removed points', () => {
    const o = new Dnp3Outstation({ binaryCount: 4 });
    o.setBinary(3, true);
    o.resize('binary', 2);
    expect(o.pendingEvents()[1]).toBe(0);
    expect(o.binary).toHaveLength(2);
  });
  it('demo mode keeps the old sample values and moves a little, at most once a second', () => {
    const o = new Dnp3Outstation({ demo: true });
    const a = flat(ask(o, { message: 1 }));
    expect(a[0]).toBe('g1v2 0..3 0=ON,1=OFF,2=ON,3=ON');
    expect(a[1]).toContain('0=2300');
    expect(o.analog[0]).toBe(2301); // it moved after that first read
    ask(o, { message: 1 });
    expect(o.analog[0]).toBe(2301); // read again at once: not again
    vi.advanceTimersByTime(1100);
    ask(o, { message: 1 });
    expect(o.analog[0]).toBe(2302);
  });
});

describe('Dnp3Receiver', () => {
  const o = new Dnp3Outstation({ analogCount: 2, binaryCount: 2, counterCount: 0 });
  const bytes = o.handle(req({ message: 1 }))!;
  it('finds fragments in chopped bytes with noise around them', () => {
    const out: ReceivedFragment[] = [];
    const r = new Dnp3Receiver((f) => out.push(f));
    const stream = Uint8Array.from([0x01, 0x02, ...bytes, 0x99, ...bytes]);
    for (let i = 0; i < stream.length; i += 3) r.push(stream.subarray(i, i + 3));
    expect(out).toHaveLength(2);
    expect(r.stats.bad).toBeGreaterThanOrEqual(3);
  });
  it("drops a frame with a bad data CRC and ignores the master's own transmissions", () => {
    const out: ReceivedFragment[] = [];
    const r = new Dnp3Receiver((f) => out.push(f));
    const bad = bytes.slice();
    bad[bad.length - 1] = bad[bad.length - 1]! ^ 1;
    r.push(bad);
    r.push(req({ message: 1 })); // an echo of our own request
    expect(out).toHaveLength(0);
    r.push(bytes);
    expect(out).toHaveLength(1);
  });
  it('a segment out of order breaks the fragment; the next one starts clean', () => {
    const app = new Uint8Array(600).fill(0);
    app[0] = packAppControl({ fir: true, fin: true, con: false, uns: false, seq: 0 });
    app[1] = 129;
    const segs = segmentFragment(app, 0);
    const frame = (i: number) =>
      buildLinkFrame({
        control: { dir: false, prm: true, fcb: false, fcvDfc: false, fn: 4 },
        dest: 1,
        src: 10,
        userData: segs[i]!,
      });
    const out: ReceivedFragment[] = [];
    const r = new Dnp3Receiver((f) => out.push(f));
    r.push(frame(0));
    r.push(frame(2)); // skipped one
    expect(out).toHaveLength(0);
    expect(r.stats.brokenFragments).toBe(1);
    for (let i = 0; i < segs.length; i++) r.push(frame(i));
    expect(out).toHaveLength(1);
    expect(out[0]!.segments).toBe(segs.length);
  });
});

// ---- exchange and master against an outstation -----------------------------------------------------------

function loopIo(
  o: Dnp3Outstation,
  opts: { drop?: () => boolean; extra?: (frame: Uint8Array) => Uint8Array | null } = {},
) {
  const listeners = new Set<(c: { bytes: Uint8Array; t: number }) => void>();
  const sent: Uint8Array[] = [];
  const io: ExchangeIO = {
    async send(bytes) {
      sent.push(bytes);
      if (opts.drop?.()) return;
      const reply = opts.extra?.(bytes) ?? o.handle(bytes);
      if (reply)
        setTimeout(() => {
          for (const l of [...listeners]) l({ bytes: reply, t: 0 });
        }, 2);
    },
    onRx(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
  return { io, sent };
}

describe('performDnp3Exchange', () => {
  const o = () => new Dnp3Outstation({ binaryCount: 2, analogCount: 1, counterCount: 1 });
  const base = { outstation: 10, master: 1, timeoutMs: 100, retries: 0 };
  it('collects the answer', async () => {
    const { io } = loopIo(o());
    const p = performDnp3Exchange(io, req({ message: 1 }), base);
    await vi.advanceTimersByTimeAsync(20);
    const r = await p;
    expect(r.status).toBe('ok');
    expect(r.fragments).toHaveLength(1);
    expect(r.iinNames).toContain('Device restart');
  });
  it('retries after a timeout and reports the attempts', async () => {
    let n = 0;
    const { io, sent } = loopIo(o(), { drop: () => ++n === 1 });
    const p = performDnp3Exchange(io, req({ message: 1 }), { ...base, retries: 1 });
    await vi.advanceTimersByTimeAsync(300);
    const r = await p;
    expect(r.status).toBe('ok');
    expect(r.attempts).toBe(2);
    expect(sent).toHaveLength(2);
  });
  it('times out after all attempts', async () => {
    const { io } = loopIo(o(), { drop: () => true });
    const p = performDnp3Exchange(io, req({ message: 1 }), { ...base, retries: 2 });
    await vi.advanceTimersByTimeAsync(500);
    const r = await p;
    expect(r).toMatchObject({ status: 'timeout', attempts: 3 });
  });
  it('ignores answers from another station', async () => {
    const other = new Dnp3Outstation({ address: 11 });
    const { io } = loopIo(o(), {
      extra: (f) => other.handle(dnp3.build({ dest: 11, src: 1, message: 1 })) ?? f,
    });
    const p = performDnp3Exchange(io, req({ message: 1 }), base);
    await vi.advanceTimersByTimeAsync(300);
    expect((await p).status).toBe('timeout');
  });
  it('can be cancelled', async () => {
    const { io } = loopIo(o(), { drop: () => true });
    const ac = new AbortController();
    const p = performDnp3Exchange(io, req({ message: 1 }), {
      ...base,
      timeoutMs: 5000,
      signal: ac.signal,
    });
    await vi.advanceTimersByTimeAsync(10);
    ac.abort();
    expect((await p).status).toBe('aborted');
  });
  it('a failed send is an error, not a timeout', async () => {
    const io: ExchangeIO = {
      send: () => Promise.reject(new Error('port closed')),
      onRx: () => () => {},
    };
    const r = await performDnp3Exchange(io, req({ message: 1 }), base);
    expect(r).toMatchObject({ status: 'error', message: 'port closed' });
  });
  it('confirms a fragment that asks for it, and collects a multi-fragment answer', async () => {
    const link = (app: number[], tseq: number) =>
      buildLinkFrame({
        control: { dir: false, prm: true, fcb: false, fcvDfc: false, fn: 4 },
        dest: 1,
        src: 10,
        userData: Uint8Array.from([0xc0 | tseq, ...app]),
      });
    const frag = (fin: boolean, seq: number) =>
      link(
        [
          packAppControl({ fir: true, fin, con: true, uns: false, seq }),
          129,
          0,
          0,
          0x01,
          0x02,
          0x00,
          0x00,
          0x00,
          0x81,
        ],
        seq,
      );
    const parts = [frag(false, 3), frag(true, 4)];
    let i = 0;
    const seenConfirms: number[] = [];
    const { io } = loopIo(o(), {
      extra: (f) => {
        const p = parseLinkFrame(f);
        const fn = p.userData[2]; // transport, app control, function
        if (fn === 0) {
          seenConfirms.push(p.userData[1]! & 0x0f);
          return i < parts.length ? parts[i++]! : null;
        }
        return parts[i++]!;
      },
    });
    const p = performDnp3Exchange(io, req({ message: 1 }), base);
    await vi.advanceTimersByTimeAsync(50);
    const r = await p;
    expect(r.status).toBe('ok');
    expect(r.fragments).toHaveLength(2);
    expect(r.confirms).toBe(2);
    expect(seenConfirms).toEqual([3, 4]);
  });
});

describe('Dnp3Master', () => {
  const deps = (io: ExchangeIO): MasterDeps => ({
    exchange: (frame, o) => performDnp3Exchange(io, frame, o),
    now: () => performance.now(),
    sleep: abortableSleep,
  });
  const cfg = (patch: Partial<MasterConfig> = {}): MasterConfig => ({
    ...defaultMasterConfig(),
    integrityMs: 0,
    eventMs: 0,
    timeoutMs: 100,
    retries: 0,
    ...patch,
  });

  it('validates its settings', () => {
    expect(validateMasterConfig(defaultMasterConfig())).toEqual({});
    expect(Object.keys(validateMasterConfig({ ...defaultMasterConfig(), master: 10 }))).toEqual([
      'master',
    ]);
    expect(
      Object.keys(
        validateMasterConfig({ ...defaultMasterConfig(), timeoutMs: 5, retries: 99, eventMs: -1 }),
      ).sort(),
    ).toEqual(['eventMs', 'retries', 'timeoutMs']);
    expect(
      () =>
        new Dnp3Master(
          { ...defaultMasterConfig(), master: 10 },
          deps(loopIo(new Dnp3Outstation()).io),
        ),
    ).toThrow();
  });

  it('an integrity poll fills the point table, clears the restart bit, polls again, then finishes', async () => {
    const o = new Dnp3Outstation({ binaryCount: 3, analogCount: 2, counterCount: 1 });
    o.setBinary(2, true);
    o.analog[1] = 777;
    o.clearEvents();
    const { io, sent } = loopIo(o);
    let finished = false;
    const m = new Dnp3Master(cfg(), deps(io), { onFinished: () => (finished = true) });
    m.start();
    await vi.advanceTimersByTimeAsync(200);
    expect(finished).toBe(true);
    expect(m.running).toBe(false);
    expect(m.pointsOf('binary').map((p) => p.value)).toEqual([false, false, true]);
    expect(m.pointsOf('analog').map((p) => p.value)).toEqual([0, 777]);
    expect(o.restart).toBe(false); // cleared by the master
    expect(m.stats).toMatchObject({ restartsSeen: 1, integrityPolls: 2, requests: 3 }); // poll, write, poll again
    expect(sent).toHaveLength(3);
  });

  it('event polls report changes, confirm them, and mark the points that changed', async () => {
    const o = new Dnp3Outstation({ binaryCount: 2, analogCount: 1, counterCount: 0 });
    o.restart = false;
    const { io } = loopIo(o);
    const m = new Dnp3Master(
      cfg({ integrityMs: 100000, eventMs: 500, eventOnIin: false }),
      deps(io),
    );
    m.start();
    await vi.advanceTimersByTimeAsync(100); // first integrity poll
    expect(m.pointsOf('binary')[0]!.value).toBe(false);
    o.setBinary(0, true);
    o.setAnalog(0, 42);
    await vi.advanceTimersByTimeAsync(600); // an event poll
    expect(m.stats.eventPolls).toBeGreaterThanOrEqual(1);
    expect(m.stats.eventsReceived).toBe(2);
    expect(m.events.toArray().map((e) => [e.kind, e.index, e.value])).toEqual([
      ['binary', 0, true],
      ['analog', 0, 42],
    ]);
    expect(m.pointsOf('binary')[0]).toMatchObject({ value: true });
    expect(m.pointsOf('binary')[0]!.changedAt).not.toBeNull();
    expect(o.pendingEvents()).toEqual({ 1: 0, 2: 0, 3: 0 }); // confirmed
    expect(m.stats.confirmsSent).toBeGreaterThanOrEqual(1); // one CONFIRM per fragment
    await m.stop();
  });

  it('polls for events at once when the IIN says there are some', async () => {
    const o = new Dnp3Outstation({ binaryCount: 1, analogCount: 0, counterCount: 0 });
    o.restart = false;
    const { io } = loopIo(o);
    const m = new Dnp3Master(cfg({ integrityMs: 400, eventMs: 0, eventOnIin: true }), deps(io));
    o.setBinary(0, true); // pending before the first poll: the integrity answer carries the class 1 bit
    m.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(m.stats.eventPolls).toBe(1);
    expect(o.pendingEvents()[1]).toBe(0);
    await m.stop();
  });

  it('IIN-triggered event polls are spaced, so an outstation with constant events cannot flood the bus', async () => {
    const o = new Dnp3Outstation({ binaryCount: 1, analogCount: 0, counterCount: 0 });
    o.restart = false;
    // an event with every read, as a very chatty point would make
    const chatty = {
      handle: (f: Uint8Array) => {
        const r = o.handle(f);
        o.setBinary(0, !o.binary[0]);
        return r;
      },
    } as unknown as Dnp3Outstation;
    const { io } = loopIo(chatty);
    const m = new Dnp3Master(
      cfg({ integrityMs: 100000, eventMs: 500, eventOnIin: true }),
      deps(io),
    );
    m.start();
    await vi.advanceTimersByTimeAsync(2000);
    await m.stop();
    expect(m.stats.eventPolls).toBeGreaterThan(5);
    expect(m.stats.eventPolls).toBeLessThanOrEqual(2000 / MIN_EVENT_GAP_MS + 2);
  });

  it('counts timeouts and keeps polling; stop() ends the loop', async () => {
    const { io } = loopIo(new Dnp3Outstation(), { drop: () => true });
    const m = new Dnp3Master(cfg({ integrityMs: 300 }), deps(io));
    m.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(m.stats.timeouts).toBeGreaterThanOrEqual(2);
    await m.stop();
    expect(m.running).toBe(false);
  });

  it('a failing port ends the run with a message', async () => {
    const io: ExchangeIO = { send: () => Promise.reject(new Error('gone')), onRx: () => () => {} };
    let fatal = '';
    const m = new Dnp3Master(cfg(), deps(io), { onFatal: (e) => (fatal = e) });
    m.start();
    await vi.advanceTimersByTimeAsync(50);
    expect(fatal).toMatch(/port/);
    expect(m.running).toBe(false);
  });
});

import { Dnp3OutstationSim } from '../src/modes/dnp3/outstationEngine';

describe('Dnp3OutstationSim (on the bus)', () => {
  const make = () => {
    const sent: Uint8Array[] = [];
    const sim = new Dnp3OutstationSim(
      { send: async (b) => void sent.push(b), now: () => performance.now() },
      { binaryCount: 2, analogCount: 2, counterCount: 1 },
    );
    sim.start();
    return { sim, sent };
  };
  it('answers requests that arrive in pieces, ignores other addresses and counts bad CRCs', async () => {
    const { sim, sent } = make();
    const r = req({ message: 1 });
    sim.push(r.subarray(0, 4));
    sim.push(r.subarray(4, 11));
    sim.push(r.subarray(11));
    sim.push(dnp3.build({ dest: 11, src: 1, message: 1 }));
    const bad = r.slice();
    bad[bad.length - 1] = bad[bad.length - 1]! ^ 1;
    sim.push(bad);
    await vi.advanceTimersByTimeAsync(5);
    expect(sim.stats).toMatchObject({ frames: 3, answered: 1, ignored: 1, badCrc: 1 });
    expect(sent).toHaveLength(1);
    expect(sim.log.toArray()[0]!.request).toContain('READ');
    expect(sim.log.toArray()[0]!.response).toContain('RESPONSE');
    sim.stop();
  });
  it('does nothing while stopped, and forgets half a frame after a pause', () => {
    const { sim, sent } = make();
    const r = req({ message: 1 });
    sim.push(r.subarray(0, 6), 0);
    sim.push(r.subarray(6), 5000); // too late: the start was forgotten
    expect(sent).toHaveLength(0);
    sim.stop();
    sim.push(r);
    expect(sim.stats.frames).toBe(0);
  });
  it('generators move points over time and the changes become events', () => {
    const { sim } = make();
    sim.outstation.restart = false;
    sim.setGenerators([{ kind: 'analog', index: 0, shape: 'ramp', min: 0, max: 100, periodS: 10 }]);
    vi.advanceTimersByTime(250);
    vi.advanceTimersByTime(2000);
    expect(sim.outstation.analog[0]).toBeGreaterThan(10);
    expect(sim.outstation.pendingEvents()[2]).toBeGreaterThanOrEqual(2);
    sim.stop();
  });
  it('configure() starts a fresh database', () => {
    const { sim } = make();
    sim.outstation.analog[0] = 5;
    sim.configure({ address: 20, analogCount: 3 });
    expect(sim.outstation.address).toBe(20);
    expect(sim.outstation.analog).toEqual([0, 0, 0]);
    sim.stop();
  });
});
