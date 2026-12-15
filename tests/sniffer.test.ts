import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GapFramer, gapThresholdMs, type RawFrame } from '../src/framing/gapFramer';
import { MAX_RTU_FRAME, matchesKnownLength, splitFrames } from '../src/framing/crcSplitter';
import { crc16Step, hasValidCrc16Modbus } from '../src/crc/crc16modbus';
import { FrameAnalyzer } from '../src/modes/sniffer/analyzer';
import { SnifferPipeline, type SniffFrame } from '../src/modes/sniffer/pipeline';
import { ModbusSlaveSim } from '../src/transport/modbusSlaveSim';
import { DEFAULT_BUS } from '../src/transport/types';
import { appendChecksum } from '../src/crc';
import { formatHex, parseHex } from '../src/util/hex';

const F = (hex: string) => appendChecksum(parseHex(hex).bytes, 'crc16-modbus');
const H = (b: Uint8Array) => formatHex(b);
const cat = (...p: Uint8Array[]) => Uint8Array.from(p.flatMap((x) => [...x]));
const bus = (patch = {}) => ({ ...DEFAULT_BUS, ...patch });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('gapThresholdMs', () => {
  it('max(minGap, 3.5 × char time) + slack, with the documented defaults 2 ms and 1.5 ms', () => {
    expect(gapThresholdMs(bus())).toBeCloseTo(5.146, 3); // 9600 8N1: 3.646 + 1.5
    expect(gapThresholdMs(bus({ baudRate: 115200 }))).toBeCloseTo(3.5, 6); // floor of 2 ms + 1.5
    expect(gapThresholdMs(bus({ baudRate: 19200, parity: 'even' }))).toBeCloseTo(3.505, 3);
    expect(
      gapThresholdMs(bus({ baudRate: 9600, dataBits: 7, parity: 'even', stopBits: 2 })),
    ).toBeCloseTo(5.51, 2);
    expect(gapThresholdMs(bus({ baudRate: 300 }))).toBeCloseTo(118.17, 2);
  });
  it('minGap and slack are adjustable; a fixed inter-frame time replaces the 3.5-char term', () => {
    expect(gapThresholdMs(bus({ baudRate: 115200 }), 10, 0)).toBe(10);
    expect(gapThresholdMs(bus(), 2, 0)).toBeCloseTo(3.646, 3);
    expect(gapThresholdMs(bus({ interFrameMs: 4 }))).toBe(5.5);
    expect(gapThresholdMs(bus({ interFrameMs: 1 }), 2, 1.5)).toBe(3.5); // floor still applies
  });
});

describe('GapFramer', () => {
  const make = (opts: Partial<ConstructorParameters<typeof GapFramer>[0]> = {}) => {
    const frames: RawFrame[] = [];
    const f = new GapFramer({ bus: bus(), onFrame: (x) => frames.push(x), ...opts });
    return { f, frames };
  };

  it('chunks closer than the threshold form one frame (a frame delivered in pieces)', () => {
    const { f, frames } = make();
    f.push(Uint8Array.of(1, 2, 3), 10);
    f.push(Uint8Array.of(4, 5), 12);
    f.push(Uint8Array.of(6), 14);
    expect(frames).toHaveLength(0);
    f.flush();
    expect(frames).toHaveLength(1);
    expect([...frames[0]!.bytes]).toEqual([1, 2, 3, 4, 5, 6]);
    expect(frames[0]).toMatchObject({ tStart: 10, tEnd: 14 });
  });

  it('a gap above the threshold ends the frame when the next chunk arrives', () => {
    const { f, frames } = make();
    f.push(Uint8Array.of(1, 2), 0);
    f.push(Uint8Array.of(3), 5.0); // 5.0 < 5.146: same frame
    f.push(Uint8Array.of(4), 10.2); // 5.2 > 5.146: new frame
    expect(frames.map((x) => [...x.bytes])).toEqual([[1, 2, 3]]);
    f.flush();
    expect(frames.map((x) => [...x.bytes])).toEqual([[1, 2, 3], [4]]);
  });

  it('the idle timer delivers the last frame without waiting for more data', () => {
    const { f, frames } = make();
    f.push(Uint8Array.of(9, 9), 100);
    vi.advanceTimersByTime(5);
    expect(frames).toHaveLength(0);
    vi.advanceTimersByTime(1); // timer rounds 5.146 ms up to 6
    expect(frames).toHaveLength(1);
    vi.advanceTimersByTime(1000);
    expect(frames).toHaveLength(1); // delivered once
  });

  it('every chunk restarts the idle timer', () => {
    const { f, frames } = make();
    f.push(Uint8Array.of(1), 0);
    vi.advanceTimersByTime(4);
    f.push(Uint8Array.of(2), 4);
    vi.advanceTimersByTime(4);
    expect(frames).toHaveLength(0);
    vi.advanceTimersByTime(2);
    expect(frames.map((x) => [...x.bytes])).toEqual([[1, 2]]);
  });

  it('settings can change while running', () => {
    const { f, frames } = make();
    f.setOptions({ slackMs: 20 });
    expect(f.thresholdMs).toBeCloseTo(23.646, 3);
    f.push(Uint8Array.of(1), 0);
    f.push(Uint8Array.of(2), 20); // 20 ms is now within the gap
    f.flush();
    expect(frames).toHaveLength(1);
    f.setOptions({ bus: bus({ baudRate: 115200 }), minGapMs: 2, slackMs: 1.5 });
    expect(f.thresholdMs).toBeCloseTo(3.5, 6);
  });

  it('flush and reset', () => {
    const { f, frames } = make();
    f.flush(); // nothing buffered: no empty frame
    f.push(Uint8Array.of(1), 0);
    f.reset();
    vi.advanceTimersByTime(100);
    expect(frames).toHaveLength(0);
    f.push(new Uint8Array(0), 0); // ignored
    f.flush();
    expect(frames).toHaveLength(0);
  });

  it('continuous noise cannot grow the buffer without bound', () => {
    const { f, frames } = make();
    for (let i = 0; i < 20; i++) f.push(new Uint8Array(512), i * 0.1);
    expect(frames.length).toBeGreaterThanOrEqual(2);
    expect(frames.every((x) => x.bytes.length <= 4096 + 512)).toBe(true);
  });
});

describe('matchesKnownLength', () => {
  it('per function code', () => {
    const m = (hex: string, len: number) => matchesKnownLength(parseHex(hex).bytes, 0, len);
    expect(m('01 03 00 00 00 0A', 8)).toBe(true);
    expect(m('01 03 14 00', 25)).toBe(true); // response: 5 + byte count 20
    expect(m('01 03 14 00', 26)).toBe(false);
    expect(m('01 83 02', 5)).toBe(true);
    expect(m('01 06 00', 8)).toBe(true);
    expect(m('01 10 00 00 00 02 04', 13)).toBe(true); // 9 + 4
    expect(m('01 10 00 00 00 02 04', 8)).toBe(true);
    expect(m('01 17 00 00 00 01 00 00 00 01 02', 15)).toBe(true); // 13 + 2
    expect(m('01 41', 10)).toBe(false); // unknown function
    expect(m('01', 5)).toBe(false);
  });
});

describe('splitFrames', () => {
  const slave = new ModbusSlaveSim({ demoData: false });
  slave.holding.forEach((_, i) => (slave.holding[i] = (i * 7919) & 0xffff));
  const resp = (req: string) => slave.handle(F(req))!;

  it('one valid frame comes back whole, not marked as split', () => {
    const r = splitFrames(F('01 03 00 00 00 0A'));
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ crcOk: true, split: false });
  });

  it('two or three merged frames are cut at the right places', () => {
    const a = F('01 03 00 00 00 0A');
    const b = resp('01 03 00 00 00 0A'); // 25 bytes
    const c = F('01 06 00 05 01 23');
    for (const parts of [
      [a, b],
      [b, c],
      [a, b, c, a],
      [c, c],
    ]) {
      const r = splitFrames(cat(...parts));
      expect(r.map((x) => H(x.bytes))).toEqual(parts.map(H));
      expect(r.every((x) => x.crcOk && x.split)).toBe(true);
    }
  });

  it('a corrupted frame is kept, and its neighbours are still recovered', () => {
    const a = F('01 03 00 00 00 0A');
    const b = resp('01 03 00 00 00 02');
    const badB = b.slice();
    badB[badB.length - 1] = badB[badB.length - 1]! ^ 0x55;
    const r1 = splitFrames(cat(a, badB));
    expect(r1.map((x) => [H(x.bytes), x.crcOk])).toEqual([
      [H(a), true],
      [H(badB), false],
    ]);
    const badA = a.slice();
    badA[3] = badA[3]! ^ 0xff;
    const r2 = splitFrames(cat(badA, b));
    expect(r2.map((x) => [H(x.bytes), x.crcOk])).toEqual([
      [H(badA), false],
      [H(b), true],
    ]);
    const r3 = splitFrames(cat(a, badB, a));
    expect(r3.map((x) => x.crcOk)).toEqual([true, false, true]);
    expect(H(cat(...r3.map((x) => x.bytes)))).toBe(H(cat(a, badB, a)));
  });

  it('never drops bytes: the pieces always concatenate to the input', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    for (let trial = 0; trial < 400; trial++) {
      const parts: Uint8Array[] = [];
      for (let k = 0; k < 1 + Math.floor(rnd() * 3); k++) {
        const f = rnd() < 0.5 ? F('01 03 00 00 00 0A') : resp('01 03 00 00 00 05');
        if (rnd() < 0.3) {
          const at = Math.floor(rnd() * f.length);
          f[at] = f[at]! ^ (1 << Math.floor(rnd() * 8));
        }
        parts.push(f);
        if (rnd() < 0.2)
          parts.push(
            Uint8Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => Math.floor(rnd() * 256)),
          );
      }
      const blob = cat(...parts);
      const out = splitFrames(blob);
      expect(H(cat(...out.map((x) => x.bytes)))).toBe(H(blob));
      for (const x of out) if (x.crcOk) expect(hasValidCrc16Modbus(x.bytes)).toBe(true);
    }
  });

  it('noise before or after a frame becomes its own crcOk:false piece', () => {
    const a = F('01 03 00 00 00 0A');
    const lead = splitFrames(cat(Uint8Array.of(0x00, 0xff, 0x13), a));
    expect(lead.map((x) => [x.bytes.length, x.crcOk])).toEqual([
      [3, false],
      [8, true],
    ]);
    const trail = splitFrames(cat(a, Uint8Array.of(0x55, 0xaa, 0x01, 0x02)));
    expect(trail.map((x) => [x.bytes.length, x.crcOk])).toEqual([
      [8, true],
      [4, false],
    ]);
  });

  it('pure junk and short chunks stay as one crcOk:false frame', () => {
    expect(splitFrames(Uint8Array.of(1, 2, 3))).toEqual([
      { bytes: Uint8Array.of(1, 2, 3), crcOk: false, split: false },
    ]);
    const junk = Uint8Array.from({ length: 40 }, (_, i) => (i * 37 + 11) & 0xff);
    const r = splitFrames(junk);
    expect(r).toHaveLength(1);
    expect(r[0]!.crcOk).toBe(false);
    expect(splitFrames(new Uint8Array(0))).toEqual([]);
  });

  it('a coincidental CRC match inside a frame does not derail the split', () => {
    // Search for a 25-byte response that has a CRC-valid proper prefix (probability ~20/65536).
    const s = new ModbusSlaveSim({ demoData: false });
    let found: Uint8Array | null = null;
    let spurious = 0;
    for (let v = 0; v < 400_000 && !found; v++) {
      s.holding[0] = v & 0xffff;
      s.holding[1] = (v * 31) & 0xffff;
      s.holding[2] = (v >> 4) & 0xffff;
      const r = s.handle(F('01 03 00 00 00 0A'))!;
      let crc = 0xffff;
      for (let k = 0; k < r.length - 1; k++) {
        crc = crc16Step(crc, r[k]!);
        if (k + 1 >= 4 && k + 1 < r.length && crc === 0) {
          found = r;
          spurious = k + 1;
          break;
        }
      }
    }
    expect(found, 'test needs a frame with a spurious CRC-valid prefix').not.toBeNull();
    expect(spurious).toBeLessThan(found!.length);
    const next = F('01 03 00 00 00 0A');
    const out = splitFrames(cat(found!, next));
    expect(out.map((x) => H(x.bytes))).toEqual([H(found!), H(next)]);
    expect(out.every((x) => x.crcOk)).toBe(true);
  });

  it('random sequences of valid frames of every kind split back exactly', () => {
    let seed = 99;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const ri = (n: number) => Math.floor(rnd() * n);
    const hexOf = (n: number) =>
      Array.from({ length: n }, () => ri(256).toString(16).padStart(2, '0')).join(' ');
    const gen = (): Uint8Array => {
      const sl = (1 + ri(247)).toString(16).padStart(2, '0');
      switch (ri(9)) {
        case 0:
          return F(`${sl} 03 ${hexOf(2)} 00 ${(1 + ri(125)).toString(16).padStart(2, '0')}`);
        case 1: {
          const n = 1 + ri(60);
          return F(`${sl} 03 ${(n * 2).toString(16).padStart(2, '0')} ${hexOf(n * 2)}`);
        }
        case 2: {
          const n = 1 + ri(30);
          return F(`${sl} 01 ${n.toString(16).padStart(2, '0')} ${hexOf(n)}`);
        }
        case 3:
          return F(`${sl} 06 ${hexOf(4)}`);
        case 4: {
          const n = 1 + ri(20);
          return F(
            `${sl} 10 ${hexOf(2)} 00 ${n.toString(16).padStart(2, '0')} ${(n * 2).toString(16).padStart(2, '0')} ${hexOf(n * 2)}`,
          );
        }
        case 5:
          return F(`${sl} 10 ${hexOf(2)} 00 ${(1 + ri(100)).toString(16).padStart(2, '0')}`);
        case 6:
          return F(`${sl} ${(0x80 | [1, 3, 4, 6, 16][ri(5)]!).toString(16)} 0${1 + ri(4)}`);
        case 7: {
          const n = 1 + ri(20);
          return F(
            `${sl} 17 ${hexOf(4)} ${hexOf(2)} 00 ${n.toString(16).padStart(2, '0')} ${(n * 2).toString(16).padStart(2, '0')} ${hexOf(n * 2)}`,
          );
        }
        default: {
          const n = 1 + ri(60);
          return F(`${sl} 04 ${(n * 2).toString(16).padStart(2, '0')} ${hexOf(n * 2)}`);
        }
      }
    };
    let mismatches = 0;
    for (let t = 0; t < 3000; t++) {
      const parts = Array.from({ length: 1 + ri(4) }, gen);
      const out = splitFrames(cat(...parts));
      if (
        out.length !== parts.length ||
        out.some((x, i) => H(x.bytes) !== H(parts[i]!) || !x.crcOk)
      )
        mismatches++;
    }
    expect(mismatches).toBe(0);
  });

  it('handles the largest frame and stays fast on a big blob of junk', () => {
    const big = F(`01 03 ${(250).toString(16)} ${'00 '.repeat(250)}`);
    expect(big.length).toBe(255);
    expect(big.length).toBeLessThanOrEqual(MAX_RTU_FRAME);
    const small = F('01 03 00 00 00 0A');
    expect(splitFrames(cat(big, small)).map((x) => x.bytes.length)).toEqual([255, 8]);
    const t = performance.now();
    const r = splitFrames(Uint8Array.from({ length: 1000 }, (_, i) => (i * 131 + 7) & 0xff));
    expect(performance.now() - t).toBeLessThan(500);
    expect(H(cat(...r.map((x) => x.bytes)))).toBe(
      H(Uint8Array.from({ length: 1000 }, (_, i) => (i * 131 + 7) & 0xff)),
    );
    expect(splitFrames(new Uint8Array(1025)).length).toBe(1); // above the search limit: kept whole
  });
});

describe('FrameAnalyzer: request/response classification and pairing', () => {
  const run = (frames: Array<[string, boolean?]>) => {
    const a = new FrameAnalyzer();
    return frames.map(([hex, ok], n) =>
      a.analyze(n, hex.includes(' ') && ok !== false ? F(hex) : parseHex(hex).bytes, ok !== false),
    );
  };
  const slave = new ModbusSlaveSim({ demoData: false });
  slave.holding[5] = 0x1234;
  slave.holding[6] = 0x5678;
  const R = (req: string) => H(slave.handle(F(req))!);

  it('pairs a response with its request and gives it the start address', () => {
    const r = run([['01 03 00 05 00 02'], [R('01 03 00 05 00 02'), false]]);
    // the second frame is already complete (with CRC): analyse it through the real path
    const a = new FrameAnalyzer();
    const q = a.analyze(0, F('01 03 00 05 00 02'), true);
    const s = a.analyze(1, slave.handle(F('01 03 00 05 00 02'))!, true);
    expect(q).toMatchObject({ kind: 'request', slave: 1, fc: 3, pairN: null });
    expect(s).toMatchObject({ kind: 'response', pairN: 0, orphan: false });
    expect(s.fields).toMatchObject({
      registers: [0x1234, 0x5678],
      startAddress: 5,
      table: 'holding',
    });
    expect(r[0]!.kind).toBe('request');
  });

  it('write echoes (FC06) and FC16 responses are recognised using the pending request', () => {
    const a = new FrameAnalyzer();
    expect(a.analyze(0, F('01 06 00 05 01 23'), true).kind).toBe('request');
    expect(a.analyze(1, F('01 06 00 05 01 23'), true)).toMatchObject({
      kind: 'response',
      pairN: 0,
    });
    expect(a.analyze(2, F('01 06 00 05 01 24'), true).kind).toBe('request'); // new value: a new request
    expect(a.analyze(3, F('01 10 00 10 00 02 04 00 0A 01 02'), true).kind).toBe('request');
    expect(a.analyze(4, F('01 10 00 10 00 02'), true)).toMatchObject({
      kind: 'response',
      pairN: 3,
    });
  });

  it('exceptions pair with the request of the same function', () => {
    const a = new FrameAnalyzer();
    a.analyze(0, F('01 03 FF FF 00 02'), true);
    const e = a.analyze(1, F('01 83 02'), true);
    expect(e).toMatchObject({ kind: 'exception', pairN: 0, fc: 0x83 });
    expect(e.summary).toMatch(/Illegal Data Address/);
    expect(e.fields).toMatchObject({ exceptionCode: 2 });
  });

  it('a response with no request is an orphan: shown, flagged, not paired, no address', () => {
    const a = new FrameAnalyzer();
    const o = a.analyze(0, F('01 03 02 12 34'), true);
    expect(o).toMatchObject({ kind: 'response', pairN: null, orphan: true });
    expect(o.summary).toMatch(/no matching request/);
    expect(o.fields).not.toHaveProperty('startAddress');
  });

  it('pairs with the MOST RECENT matching request; same slave and function only', () => {
    const a = new FrameAnalyzer();
    a.analyze(0, F('01 03 00 00 00 01'), true); // never answered
    a.analyze(1, F('01 03 00 10 00 01'), true); // newer, same slave+fc
    expect(a.analyze(2, F('01 03 02 00 07'), true)).toMatchObject({ pairN: 1 });
    expect(a.analyze(3, F('01 03 02 00 08'), true).orphan).toBe(true); // request 0 was replaced, not kept
  });

  it('interleaved slaves and functions pair correctly', () => {
    const a = new FrameAnalyzer();
    a.analyze(0, F('01 03 00 00 00 01'), true);
    a.analyze(1, F('02 03 00 00 00 01'), true);
    a.analyze(2, F('01 04 00 00 00 01'), true);
    expect(a.analyze(3, F('02 03 02 00 02'), true).pairN).toBe(1);
    expect(a.analyze(4, F('01 04 02 00 04'), true).pairN).toBe(2);
    expect(a.analyze(5, F('01 03 02 00 01'), true).pairN).toBe(0);
  });

  it('FC01/02: a response as short as a request is told apart by the pending request', () => {
    const a = new FrameAnalyzer();
    a.analyze(0, F('01 01 00 00 00 14'), true); // 20 coils → 3 data bytes → response is 8 bytes, like a request
    expect(a.analyze(1, F('01 01 03 FF 00 0F'), true)).toMatchObject({
      kind: 'response',
      pairN: 0,
    });
    expect(a.analyze(2, F('01 01 00 00 00 14'), true).kind).toBe('request'); // the real request again
  });

  it('broadcast requests expect no answer', () => {
    const a = new FrameAnalyzer();
    expect(a.analyze(0, F('00 06 00 00 00 01'), true).kind).toBe('request');
    expect(a.analyze(1, F('00 06 00 00 00 01'), true).kind).toBe('request');
  });

  it('bad-CRC frames are "unknown", never paired and never disturb pending requests', () => {
    const a = new FrameAnalyzer();
    a.analyze(0, F('01 03 00 00 00 01'), true);
    const bad = a.analyze(1, parseHex('01 03 02 00').bytes, false);
    expect(bad).toMatchObject({ kind: 'unknown', slave: 1, fc: 3, pairN: null });
    expect(a.analyze(2, F('01 03 02 00 09'), true).pairN).toBe(0);
    expect(a.analyze(3, parseHex('').bytes, false)).toMatchObject({
      kind: 'unknown',
      slave: null,
      fc: null,
    });
  });

  it('unknown function codes: second frame with the same function is the answer', () => {
    const a = new FrameAnalyzer();
    expect(a.analyze(0, F('01 41 AA'), true).kind).toBe('request');
    expect(a.analyze(1, F('01 41 BB'), true)).toMatchObject({ kind: 'response', pairN: 0 });
  });
});

describe('SnifferPipeline: ACCEPTANCE with realistic chunking', () => {
  // Bus: 9600 8N1 → gap threshold 5.146 ms
  const s1 = new ModbusSlaveSim({ unitId: 1, demoData: false });
  s1.holding.forEach((_, i) => (s1.holding[i] = (100 + i) & 0xffff));
  s1.input[0] = 0x0b0b;
  s1.input[1] = 0x0c0c;

  const reqA = F('01 03 00 00 00 0A');
  const respA = s1.handle(reqA)!;
  const reqB = F('01 04 00 00 00 02');
  const respB = s1.handle(reqB)!;
  const reqC = F('01 06 00 05 01 23');
  const respC = s1.handle(reqC)!;
  const badE = F('01 03 00 00 00 01');
  badE[badE.length - 1] = badE[badE.length - 1]! ^ 0xff;
  const reqD = F('01 03 FF FF 00 02');
  const excD = s1.handle(reqD)!;
  const orphanG = F('01 03 02 12 34');
  const reqH = F('01 10 00 10 00 02 04 00 0A 01 02');
  const respH = s1.handle(reqH)!;

  /** (arrival time ms, bytes) as a USB adapter would deliver them. */
  const chunks: Array<[number, Uint8Array]> = [
    [1.0, reqA.slice(0, 3)], //                      frame A arrives in two pieces...
    [3.0, reqA.slice(3)], //                         ...2 ms apart: still one frame (split frame)
    [20, respA], //                                  response in one chunk
    [60, cat(reqB, respB)], //                       request + response merged into one chunk
    [100, cat(reqC, respC.slice(0, 3))], //          merged AND split: request + start of the echo,
    [102, respC.slice(3)], //                        the rest 2 ms later
    [140, badE], //                                  a frame with a bad CRC: must be kept
    [200, reqD],
    [210, excD], //                                  exception response
    [300, orphanG], //                               response whose request we never saw
    [400, reqH],
    [410, respH], //                                 the last frame: only the idle timer can deliver it
  ];

  const expected = [
    // [hex, kind, crcOk, pairN, split]
    [reqA, 'request', true, null, false],
    [respA, 'response', true, 0, false],
    [reqB, 'request', true, null, true],
    [respB, 'response', true, 2, true],
    [reqC, 'request', true, null, true],
    [respC, 'response', true, 4, true],
    [badE, 'unknown', false, null, false],
    [reqD, 'request', true, null, false],
    [excD, 'exception', true, 7, false],
    [orphanG, 'response', true, null, false],
    [reqH, 'request', true, null, false],
    [respH, 'response', true, 10, false],
  ] as const;

  function replay(advanceClock: boolean): SniffFrame[] {
    const frames: SniffFrame[] = [];
    const decoded: Array<Record<string, unknown> | null> = [];
    const p = new SnifferPipeline({
      bus: bus(),
      t0: 0,
      onFrame: (f, d) => (frames.push(f), decoded.push(d)),
    });
    expect(p.thresholdMs).toBeCloseTo(5.146, 3);
    let now = 0;
    for (const [t, bytes] of chunks) {
      if (advanceClock) vi.advanceTimersByTime(t - now); // idle timers run as in real life
      now = t;
      p.push(bytes, t);
    }
    expect(frames.length).toBeLessThan(expected.length); // the final frame is still buffered
    vi.advanceTimersByTime(6); // idle timer delivers it
    (replay as unknown as { decoded: typeof decoded }).decoded = decoded;
    return frames;
  }

  for (const advance of [false, true]) {
    it(`yields exactly the expected frames and pairs (timers ${advance ? 'running in step' : 'idle until the end'})`, () => {
      const frames = replay(advance);
      expect(frames.map((f) => f.n)).toEqual(expected.map((_, i) => i));
      expect(frames.map((f) => f.hex)).toEqual(expected.map((e) => H(e[0])));
      expect(frames.map((f) => f.kind)).toEqual(expected.map((e) => e[1]));
      expect(frames.map((f) => f.crcOk)).toEqual(expected.map((e) => e[2]));
      expect(frames.map((f) => f.pairN)).toEqual(expected.map((e) => e[3]));
      expect(frames.map((f) => f.split)).toEqual(expected.map((e) => e[4]));
      expect(frames.every((f) => !f.joined)).toBe(true);
      expect(frames.map((f) => f.orphan)).toEqual(expected.map((_, i) => i === 9));
      expect(frames.map((f) => f.len)).toEqual(expected.map((e) => e[0].length));
    });
  }

  it('responses inherit the request address; summaries and decoded fields are filled in', () => {
    const frames = replay(false);
    const dec = (replay as unknown as { decoded: Array<Record<string, unknown> | null> }).decoded;
    expect(frames[1]!.summary).toBe('Read Holding Registers: 10 registers');
    expect(dec[1]).toMatchObject({
      startAddress: 0,
      table: 'holding',
      registers: Array.from({ length: 10 }, (_, i) => 100 + i),
    });
    expect(dec[3]).toMatchObject({ registers: [0x0b0b, 0x0c0c], table: 'input' });
    expect(frames[8]!.summary).toMatch(/Exception 02: Illegal Data Address/);
    expect(frames[6]!.summary).toMatch(/Bad CRC/);
    expect(frames[9]!.summary).toMatch(/no matching request/);
    expect(dec[6]).toBeNull();
  });

  it('timestamps are relative to the start and increase; Δt is measured start to start', () => {
    const frames = replay(false);
    expect(frames[0]).toMatchObject({ t: 1.0, dt: null });
    expect(frames[1]!.t).toBe(20);
    expect(frames[1]!.dt).toBeCloseTo(19, 6);
    // frames cut from one chunk are spaced by the time their bytes take on the wire (10 bits/byte at 9600)
    expect(frames[3]!.t - frames[2]!.t).toBeCloseTo((reqB.length * 10 * 1000) / 9600, 3);
    for (let i = 1; i < frames.length; i++)
      expect(frames[i]!.t).toBeGreaterThanOrEqual(frames[i - 1]!.t);
  });

  it('is purely passive: it exposes no way to transmit', () => {
    const p = new SnifferPipeline({ bus: bus(), t0: 0, onFrame: () => {} });
    expect(
      Object.getOwnPropertyNames(Object.getPrototypeOf(p)).filter((k) =>
        /write|send|transmit/i.test(k),
      ),
    ).toEqual([]);
  });
});

describe('SnifferPipeline: fragments that arrive with a pause (re-joining)', () => {
  const slave = new ModbusSlaveSim({ demoData: false });
  slave.holding.forEach((_, i) => (slave.holding[i] = i));
  const reqA = F('01 03 00 00 00 0A');
  const respA = slave.handle(reqA)!; // 25 bytes
  const reqB = F('01 06 00 05 01 23');

  const collect = () => {
    const frames: SniffFrame[] = [];
    const p = new SnifferPipeline({ bus: bus(), t0: 0, onFrame: (f) => frames.push(f) });
    return { p, frames };
  };
  const run = (p: SnifferPipeline, chunks: Array<[number, Uint8Array]>) => {
    let now = 0;
    for (const [t, b] of chunks) {
      vi.advanceTimersByTime(t - now);
      now = t;
      p.push(b, t);
    }
    vi.advanceTimersByTime(200);
  };

  it('a frame delivered in two halves 12 ms apart (gap rule alone would see two CRC errors) is one frame', () => {
    const { p, frames } = collect();
    run(p, [
      [10, respA.slice(0, 10)],
      [22, respA.slice(10)], // 12 ms > 5.15 ms gap, < join window
    ]);
    expect(frames.map((f) => [f.hex, f.crcOk, f.joined])).toEqual([[H(respA), true, true]]);
    expect(frames[0]!.t).toBe(10);
  });

  it('three fragments are collected until the frame is complete', () => {
    const { p, frames } = collect();
    run(p, [
      [10, respA.slice(0, 7)],
      [20, respA.slice(7, 15)],
      [30, respA.slice(15)],
    ]);
    expect(frames.map((f) => [f.hex, f.crcOk, f.joined])).toEqual([[H(respA), true, true]]);
  });

  it('the second half may also carry the next whole frame', () => {
    const { p, frames } = collect();
    run(p, [
      [10, respA.slice(0, 10)],
      [22, cat(respA.slice(10), reqB)],
    ]);
    expect(frames.map((f) => [f.hex, f.crcOk, f.joined, f.split])).toEqual([
      [H(respA), true, true, true],
      [H(reqB), true, false, true],
    ]);
  });

  it('fragments that never complete are reported as bad-CRC frames after the wait, in order, not dropped', () => {
    const { p, frames } = collect();
    run(p, [
      [10, respA.slice(0, 10)],
      [500, reqB], // far too late to be the rest
    ]);
    expect(frames.map((f) => [f.hex, f.crcOk, f.kind])).toEqual([
      [H(respA.slice(0, 10)), false, 'unknown'],
      [H(reqB), true, 'request'],
    ]);
  });

  it('a bad fragment is not glued onto an unrelated valid frame that follows quickly', () => {
    const { p, frames } = collect();
    run(p, [
      [10, Uint8Array.of(0x01, 0x03, 0x14)],
      [20, reqB], // valid on its own: must not be swallowed
    ]);
    expect(frames.map((f) => [f.hex, f.crcOk, f.joined])).toEqual([
      ['01 03 14', false, false],
      [H(reqB), true, false],
    ]);
  });

  it('flush() delivers a held fragment immediately (e.g. when sniffing stops)', () => {
    const { p, frames } = collect();
    p.push(respA.slice(0, 10), 10);
    vi.advanceTimersByTime(7); // framer emits; the fragment is now being held
    expect(frames).toHaveLength(0);
    p.flush();
    expect(frames.map((f) => f.crcOk)).toEqual([false]);
  });

  it('numbering, pairing and timestamps stay in order when fragments are re-joined', () => {
    const { p, frames } = collect();
    run(p, [
      [5, reqA],
      [30, respA.slice(0, 12)],
      [44, respA.slice(12)],
      [100, reqB],
      [112, reqB],
    ]);
    expect(frames.map((f) => [f.n, f.kind, f.pairN])).toEqual([
      [0, 'request', null],
      [1, 'response', 0],
      [2, 'request', null],
      [3, 'response', 2],
    ]);
    for (let i = 1; i < frames.length; i++)
      expect(frames[i]!.t).toBeGreaterThanOrEqual(frames[i - 1]!.t);
  });
});
