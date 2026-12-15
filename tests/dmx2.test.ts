import { describe, expect, it, vi } from 'vitest';
import {
  BAUD_BREAK_MAX_HZ,
  DMX_BUS,
  DmxSender,
  baudBreakSettings,
  maxRefreshHz,
  type DmxDeps,
} from '../src/protocols/dmx';
import { sendDmxPacket } from '../src/modes/dmx/breakMethods';
import { DmxReceiver, type DmxPacket } from '../src/modes/dmx/receiver';
import {
  FIXTURE_PRESETS,
  chaseFrame,
  chaseDuration,
  crossfade,
  fixtureColor,
  nextFreeAddress,
  patchProblems,
  type Chase,
  type Scene,
} from '../src/modes/dmx/show';
import { MockTransport } from '../src/transport/mock';
import { abortableSleep } from '../src/util/sleep';
import { DEFAULT_BUS } from '../src/transport/types';

describe('baud-rate BREAK', () => {
  it('a 0x00 byte at ~90 kbaud is ≥ 88 µs low, with a 1-bit mark after it', () => {
    const { bus, lowUs } = baudBreakSettings(100);
    expect(bus).toMatchObject({ baudRate: 90000, dataBits: 8, parity: 'none', stopBits: 1 });
    expect(lowUs).toBeCloseTo(100, 6);
    expect(lowUs).toBeGreaterThanOrEqual(88);
    expect(1e6 / bus.baudRate).toBeGreaterThanOrEqual(8); // mark after break ≥ 8 µs
  });
  it('longer BREAKs lower the baud rate, within what adapters take', () => {
    expect(baudBreakSettings(300).bus.baudRate).toBe(30000);
    expect(baudBreakSettings(100000).bus.baudRate).toBe(9600);
    expect(baudBreakSettings(1).bus.baudRate).toBe(115200);
  });
  it('the refresh rate is capped for the slow method only', () => {
    expect(maxRefreshHz(24, 1, 'baud')).toBe(BAUD_BREAK_MAX_HZ);
    expect(maxRefreshHz(24, 1, 'signal')).toBeGreaterThan(BAUD_BREAK_MAX_HZ);
    expect(maxRefreshHz(512, 1, 'baud')).toBeLessThanOrEqual(BAUD_BREAK_MAX_HZ);
  });
});

describe('sendDmxPacket against the mock port', () => {
  const frame = Uint8Array.of(0, 1, 2, 3);
  async function open() {
    const t = new MockTransport({ mode: 'loopback' });
    await t.open({ ...DMX_BUS });
    return t;
  }
  it('signal method: BREAK then the frame', async () => {
    const t = await open();
    await sendDmxPacket(t, 'signal', 1.5, frame);
    expect(t.log.map((e) => e.op)).toEqual(['break', 'write']);
    expect(t.breaks).toEqual([1.5]);
    expect([...t.written[0]!]).toEqual([0, 1, 2, 3]);
    expect(t.reconfigs).toHaveLength(0);
  });
  it('baud method: slow settings, one 0x00, DMX settings again, then the frame', async () => {
    const t = await open();
    await sendDmxPacket(t, 'baud', 0.1, frame);
    expect(t.log.map((e) => e.op)).toEqual(['reconfigure', 'write', 'reconfigure', 'write']);
    expect(t.breaks).toHaveLength(0); // no BREAK signal used
    expect(t.reconfigs[0]!.baudRate).toBeLessThan(115201);
    expect(t.reconfigs[1]).toEqual({ ...DMX_BUS });
    expect([...t.written[0]!]).toEqual([0]);
    expect([...t.written[1]!]).toEqual([0, 1, 2, 3]);
    expect(t.bus).toEqual({ ...DMX_BUS });
  });
  it('baud method restores the DMX settings even if the 0x00 cannot be written', async () => {
    const t = await open();
    t.write = async () => {
      throw new Error('boom');
    };
    await expect(sendDmxPacket(t, 'baud', 0.1, frame)).rejects.toThrow('boom');
    expect(t.reconfigs.at(-1)).toEqual({ ...DMX_BUS });
  });
  it('a transport that cannot reconfigure gives a clear error', async () => {
    const t = await open();
    (t as { reconfigure?: unknown }).reconfigure = undefined;
    await expect(sendDmxPacket(t, 'baud', 0.1, frame)).rejects.toThrow(/baud rate/);
  });
  it('the sender uses the chosen method and the capped rate', async () => {
    vi.useFakeTimers();
    const methods: string[] = [];
    const deps: DmxDeps = {
      sendBreak: async () => {},
      send: async () => {},
      sendPacket: async (_ms, _f, m) => void methods.push(m),
      now: () => performance.now(),
      sleep: abortableSleep,
    };
    const s = new DmxSender(
      deps,
      { slots: 24, hz: 40, breakMs: 1, breakMethod: 'baud' },
      () => new Uint8Array(24),
    );
    expect(s.effectiveHz).toBe(BAUD_BREAK_MAX_HZ);
    s.start();
    await vi.advanceTimersByTimeAsync(130);
    await s.stop();
    expect(methods.length).toBeGreaterThanOrEqual(2);
    expect(new Set(methods)).toEqual(new Set(['baud']));
    vi.useRealTimers();
  });
  it('baud method without sendPacket stops with an error instead of sending nothing', async () => {
    const errors: string[] = [];
    const deps: DmxDeps = {
      sendBreak: async () => {},
      send: async () => {},
      now: () => 0,
      sleep: async () => {},
    };
    const s = new DmxSender(
      deps,
      { slots: 4, hz: 10, breakMs: 1, breakMethod: 'baud' },
      () => new Uint8Array(4),
      { onError: (m) => errors.push(m) },
    );
    s.start();
    await s.stop();
    expect(errors[0]).toMatch(/not available/);
  });
});

describe('DmxReceiver', () => {
  const packets: DmxPacket[] = [];
  const make = () => {
    packets.length = 0;
    return new DmxReceiver((p) => packets.push(p));
  };
  it('cuts a synthetic stream into packets at each BREAK', () => {
    const r = make();
    r.push(Uint8Array.of(9, 9)); // before the first BREAK: unknown alignment
    for (let n = 0; n < 5; n++) {
      r.breakSeen(n * 25);
      r.push(Uint8Array.of(0, n, n + 1)); // split across two reads
      r.push(Uint8Array.of(n + 2));
    }
    r.flush();
    expect(packets).toHaveLength(5);
    expect(packets.map((p) => [...p.slots])).toEqual([0, 1, 2, 3, 4].map((n) => [n, n + 1, n + 2]));
    expect(packets.every((p) => p.startCode === 0)).toBe(true);
    expect(packets.map((p) => p.intervalMs)).toEqual([null, 25, 25, 25, 25]);
    expect(r.stats).toMatchObject({
      packets: 5,
      breaks: 5,
      orphanBytes: 2,
      lastSlots: 3,
      nonZeroStart: 0,
    });
    expect(r.stats.rateHz).toBeCloseTo(40, 6);
  });
  it('full 512-slot packets, and extra bytes are dropped but reported', () => {
    const r = make();
    r.breakSeen(0);
    r.push(new Uint8Array(513).fill(7));
    r.breakSeen(30);
    r.push(new Uint8Array(600));
    r.flush();
    expect(packets[0]!.slots).toHaveLength(512);
    expect(packets[0]!.overrun).toBe(false);
    expect(packets[1]!.slots).toHaveLength(512);
    expect(packets[1]!.overrun).toBe(true);
  });
  it('counts non-zero start codes and ignores empty packets', () => {
    const r = make();
    r.breakSeen(0);
    r.breakSeen(10); // a BREAK with nothing after it
    r.push(Uint8Array.of(0xcc, 1, 2));
    r.flush();
    expect(packets).toHaveLength(1);
    expect(packets[0]).toMatchObject({ startCode: 0xcc });
    expect(r.stats.nonZeroStart).toBe(1);
    expect(r.stats.breaks).toBe(2);
  });
  it('end to end through the mock port: BreakError events and bytes in order', async () => {
    const t = new MockTransport({ mode: 'loopback', latencyMs: 0 });
    await t.open({ ...DMX_BUS });
    const r = make();
    t.onData((c) => r.push(c.bytes));
    t.onError((e) => e.name === 'BreakError' && r.breakSeen(0));
    for (let n = 0; n < 3; n++) {
      t.simulateBreak();
      t.inject(Uint8Array.of(0, 10 + n, 20 + n));
      await new Promise((res) => setTimeout(res, 5));
    }
    r.flush();
    expect(packets.map((p) => [...p.slots])).toEqual([
      [10, 20],
      [11, 21],
      [12, 22],
    ]);
    await t.close();
  });
  it('never throws on random input', () => {
    const r = make();
    let s = 3;
    for (let i = 0; i < 2000; i++) {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      if (s % 7 === 0) r.breakSeen(i);
      else r.push(Uint8Array.from({ length: s % 40 }, () => s & 0xff));
    }
    r.flush();
    expect(r.stats.packets).toBeGreaterThan(0);
  });
});

describe('scenes and chases', () => {
  const scene = (id: string, v: number): Scene => ({
    id,
    name: id,
    values: new Array(512).fill(v),
  });
  const scenes = new Map([scene('a', 100), scene('b', 200)].map((s) => [s.id, s]));
  const out = () => new Uint8Array(512);
  it('crossfade interpolates and clamps', () => {
    const o = out();
    crossfade([0, 100], [100, 0], 0.5, o);
    expect([o[0], o[1]]).toEqual([50, 50]);
    expect(crossfade([0], [255], 2, o)[0]).toBe(255);
    expect(crossfade([0], [255], -1, o)[0]).toBe(0);
    expect(crossfade([0], [255], NaN, o)[0]).toBe(255);
  });
  const chase: Chase = {
    id: 'c',
    name: 'c',
    loop: false,
    steps: [
      { sceneId: 'a', fadeMs: 1000, holdMs: 1000 },
      { sceneId: 'b', fadeMs: 1000, holdMs: 500 },
    ],
  };
  const start = new Array(512).fill(0);
  it('fades from the starting levels, holds, fades to the next, then ends', () => {
    const o = out();
    expect(chaseDuration(chase)).toBe(3500);
    expect(chaseFrame(chase, scenes, start, 0, o)).toEqual({ step: 0, fading: true, done: false });
    expect(o[0]).toBe(0);
    chaseFrame(chase, scenes, start, 500, o);
    expect(o[0]).toBe(50);
    expect(chaseFrame(chase, scenes, start, 1500, o)).toMatchObject({ step: 0, fading: false });
    expect(o[0]).toBe(100);
    chaseFrame(chase, scenes, start, 2500, o); // halfway through the fade 100 → 200
    expect(o[0]).toBe(150);
    expect(chaseFrame(chase, scenes, start, 3200, o)).toMatchObject({
      step: 1,
      fading: false,
      done: false,
    });
    expect(o[0]).toBe(200);
    expect(chaseFrame(chase, scenes, start, 9999, o)).toMatchObject({ step: 1, done: true });
    expect(o[0]).toBe(200);
  });
  it('loops: the second time round the first step fades from the last scene', () => {
    const o = out();
    const loop = { ...chase, loop: true };
    chaseFrame(loop, scenes, start, 3500 + 500, o);
    expect(o[0]).toBe(150); // 200 → 100 halfway
    expect(chaseFrame(loop, scenes, start, 3500 * 40 + 1500, o)).toMatchObject({ done: false });
    expect(o[0]).toBe(100);
  });
  it('skips steps whose scene is gone; an empty chase leaves the levels alone', () => {
    const o = out();
    const c: Chase = {
      ...chase,
      steps: [{ sceneId: 'gone', fadeMs: 0, holdMs: 100 }, ...chase.steps],
    };
    chaseFrame(c, scenes, start, 500, o);
    expect(o[0]).toBe(50);
    expect(
      chaseFrame({ ...chase, steps: [] }, scenes, new Array(512).fill(9), 100, o),
    ).toMatchObject({ done: true });
    expect(o[0]).toBe(9);
  });
  it('zero fade and hold times do not divide by zero', () => {
    const o = out();
    const c: Chase = { ...chase, steps: [{ sceneId: 'b', fadeMs: 0, holdMs: 0 }] };
    expect(chaseFrame(c, scenes, start, 0, o)).toMatchObject({ done: true });
    expect(o[0]).toBe(200);
  });
});

describe('fixture patch', () => {
  const rgb = { id: 'f1', presetId: 'rgb', name: 'Wash 1', address: 1 };
  it('detects overlaps, unknown types and fixtures past 512', () => {
    expect(patchProblems([rgb, { ...rgb, id: 'f2', name: 'Wash 2', address: 4 }])).toEqual([]);
    expect(
      patchProblems([rgb, { ...rgb, id: 'f2', name: 'Wash 2', address: 3 }])[0]!.message,
    ).toContain('overlaps');
    expect(patchProblems([{ ...rgb, address: 511 }])[0]!.message).toContain('outside');
    expect(patchProblems([{ ...rgb, presetId: 'nope' }])[0]!.message).toContain('unknown');
  });
  it('finds the next free block', () => {
    expect(nextFreeAddress([], 3)).toBe(1);
    expect(nextFreeAddress([rgb], 4)).toBe(4);
    expect(nextFreeAddress([{ ...rgb, address: 2 }], 3)).toBe(5);
    expect(nextFreeAddress([{ ...rgb, address: 1 }], 513)).toBeNull();
  });
  it('mixes a swatch colour with dimmer and white', () => {
    const preset = FIXTURE_PRESETS.find((p) => p.id === 'rgb-dim')!;
    const v = new Array(512).fill(0);
    v.splice(10, 4, 128, 255, 0, 100);
    expect(fixtureColor(preset, 11, v)).toEqual([128, 0, 50]);
    expect(
      fixtureColor(
        FIXTURE_PRESETS.find((p) => p.id === 'dimmer')!,
        1,
        v,
      ),
    ).toBeNull();
    const rgbw = FIXTURE_PRESETS.find((p) => p.id === 'rgbw')!;
    expect(fixtureColor(rgbw, 1, [10, 20, 30, 100])).toEqual([110, 120, 130]);
  });
  it('built-in presets have unique ids and at least one channel', () => {
    expect(new Set(FIXTURE_PRESETS.map((p) => p.id)).size).toBe(FIXTURE_PRESETS.length);
    expect(FIXTURE_PRESETS.every((p) => p.channels.length > 0)).toBe(true);
    void DEFAULT_BUS;
  });
});

import { sanitizeShow } from '../src/modes/dmx/show';

describe('sanitizeShow', () => {
  it('keeps good data and repairs bad data without throwing', () => {
    expect(sanitizeShow(null)).toEqual({ scenes: [], chases: [], fixtures: [], fadeMs: 1000 });
    expect(sanitizeShow('x').scenes).toEqual([]);
    const d = sanitizeShow({
      fadeMs: -5,
      scenes: [
        { id: 'a', name: '  Warm ', values: [300, -4, 'x', 7] },
        { id: 'a', name: '', values: [] },
        7,
        { values: 'no' },
      ],
      chases: [
        {
          id: 'c',
          name: 'C',
          loop: false,
          steps: [{ sceneId: 'a', fadeMs: 'x', holdMs: 500 }, { sceneId: 3 }, null],
        },
      ],
      fixtures: [
        { id: 'f', presetId: 'rgb', name: 'W', address: 1.5 },
        { id: 'g', presetId: 'rgb', name: 'W', address: 4 },
        { presetId: 1 },
      ],
    });
    expect(d.fadeMs).toBe(0);
    expect(d.scenes.map((s) => [s.id, s.name])).toEqual([
      ['a', 'Warm'],
      ['a_', 'Scene'],
    ]);
    expect(d.scenes[0]!.values.slice(0, 4)).toEqual([255, 0, 0, 7]);
    expect(d.scenes[0]!.values).toHaveLength(512);
    expect(d.chases[0]).toMatchObject({
      loop: false,
      steps: [{ sceneId: 'a', fadeMs: 0, holdMs: 500 }],
    });
    expect(d.fixtures).toHaveLength(1);
    expect(d.fixtures[0]!.address).toBe(4);
  });
  it('survives random junk', () => {
    let s = 11;
    const junk = (): unknown => {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      return [null, 1, 'a', [], {}, { scenes: [junk2()], chases: [junk2()], fixtures: [junk2()] }][
        s % 6
      ];
    };
    const junk2 = (): unknown => ({
      id: s % 3,
      values: s % 2 ? [1, 2] : 'x',
      steps: s % 2 ? [{}] : 0,
      presetId: 'rgb',
      address: s,
    });
    for (let i = 0; i < 500; i++) sanitizeShow(junk());
  });
});
