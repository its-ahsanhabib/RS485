import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LengthFinder, GapFinder, type FoundFrame, type Probe } from '../src/framing/frameFinder';
import { SnifferPipeline, type SniffFrame } from '../src/modes/sniffer/pipeline';
import { analyzeCapture } from '../src/modes/sniffer/replayCapture';
import { toCaptureFrame } from '../src/modes/sniffer/recorder';
import {
  getSnifferProtocol,
  listSnifferProtocols,
  modbusRtuSniffer,
  rawGapSniffer,
  registerSnifferProtocol,
  snifferProtocolForCapture,
  unregisterSnifferProtocol,
  type SnifferProtocol,
} from '../src/modes/sniffer/snifferProtocols';
import { appendChecksum } from '../src/crc';
import { DEFAULT_BUS } from '../src/transport/types';
import { formatHex, parseHex } from '../src/util/hex';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

// ---- a stub protocol: AA | LEN | payload (LEN bytes) | XOR of everything before it -----------------
// payload[0] is the function (>= 0x80 means a response), payload[1] the address.

const xor = (b: ArrayLike<number>) => Array.from(b).reduce((a, v) => a ^ v, 0);
const stubFrame = (fn: number, addr: number, ...data: number[]) => {
  const body = [0xaa, 2 + data.length, fn, addr, ...data];
  return Uint8Array.from([...body, xor(body)]);
};
function stubProbe(buf: Uint8Array): Probe {
  if (buf[0] !== 0xaa) return { kind: 'garbage' };
  if (buf.length < 2) return { kind: 'need-more' };
  const total = 3 + buf[1]!;
  if (buf.length < total) return { kind: 'need-more' };
  return {
    kind: 'frame',
    length: total,
    crcOk: xor(buf.subarray(0, total - 1)) === buf[total - 1],
  };
}
const stubOk = (b: Uint8Array) =>
  b.length >= 4 &&
  b[0] === 0xaa &&
  stubProbe(b).kind === 'frame' &&
  (stubProbe(b) as { crcOk: boolean }).crcOk;

const stub: SnifferProtocol = {
  id: 'stub',
  label: 'Stub',
  description: 'test protocol',
  captureProtocolId: 'stub',
  columns: { address: 'Addr', function: 'Fn' },
  usesGap: false,
  createFinder: (c) => new LengthFinder({ ...c, probe: stubProbe, idleMs: 50 }),
  createAnalyzer: () => {
    let pending: { n: number; fn: number } | null = null;
    return {
      reset: () => (pending = null),
      analyze(n, bytes, crcOk) {
        const base = { slave: null, fc: null, pairN: null, orphan: false, fields: null };
        if (!crcOk || bytes.length < 4)
          return { ...base, kind: 'unknown' as const, summary: 'bad frame' };
        const fn = bytes[2]!;
        const addr = bytes[3]!;
        if (fn < 0x80) {
          pending = { n, fn };
          return {
            ...base,
            kind: 'request' as const,
            slave: addr,
            fc: fn,
            summary: `req ${fn}`,
            fields: { fn },
          };
        }
        const p = pending;
        pending = null;
        return {
          ...base,
          kind: 'response' as const,
          slave: addr,
          fc: fn & 0x7f,
          summary: `resp ${fn & 0x7f}`,
          pairN: p && p.fn === (fn & 0x7f) ? p.n : null,
          orphan: !p,
        };
      },
    };
  },
  checkIntegrity: stubOk,
};

function run(
  proto: SnifferProtocol,
  chunks: Array<[number, Uint8Array]>,
  finish = 1000,
): { frames: SniffFrame[]; decoded: Array<Record<string, unknown> | null> } {
  const frames: SniffFrame[] = [];
  const decoded: Array<Record<string, unknown> | null> = [];
  const p = new SnifferPipeline({
    protocol: proto,
    bus: DEFAULT_BUS,
    t0: 0,
    onFrame: (f, d) => (frames.push(f), decoded.push(d)),
  });
  let now = 0;
  for (const [t, b] of chunks) {
    vi.advanceTimersByTime(t - now);
    now = t;
    p.push(b, t);
  }
  vi.advanceTimersByTime(finish);
  p.flush();
  return { frames, decoded };
}

describe('sniffer protocol registry', () => {
  it('has Modbus RTU and raw frames built in', () => {
    expect(listSnifferProtocols().map((p) => p.id)).toEqual(
      expect.arrayContaining(['modbus-rtu', 'raw-gap']),
    );
    expect(getSnifferProtocol('modbus-rtu')).toBe(modbusRtuSniffer);
    expect(getSnifferProtocol('nope')).toBeUndefined();
  });
  it('maps capture protocol ids back; captures with none are Modbus RTU', () => {
    expect(snifferProtocolForCapture(undefined)).toBe(modbusRtuSniffer);
    expect(snifferProtocolForCapture('modbus-rtu')).toBe(modbusRtuSniffer);
    expect(snifferProtocolForCapture('raw')).toBe(rawGapSniffer);
    expect(snifferProtocolForCapture('unheard-of')).toBeUndefined();
  });
  it('register / unregister', () => {
    registerSnifferProtocol(stub);
    expect(snifferProtocolForCapture('stub')).toBe(stub);
    unregisterSnifferProtocol('stub');
    expect(getSnifferProtocol('stub')).toBeUndefined();
  });
});

describe('LengthFinder with a stub protocol', () => {
  const collect = () => {
    const out: FoundFrame[] = [];
    const f = new LengthFinder({
      bus: DEFAULT_BUS,
      probe: stubProbe,
      idleMs: 50,
      onFrame: (x) => out.push(x),
    });
    return { f, out };
  };

  it('finds frames however the stream is chopped', () => {
    const a = stubFrame(1, 5, 9, 9);
    const b = stubFrame(0x81, 5, 7);
    const all = Uint8Array.from([...a, ...b]);
    for (let cut = 1; cut < all.length; cut++) {
      const { f, out } = collect();
      f.push(all.subarray(0, cut), 0);
      f.push(all.subarray(cut), 1);
      f.flush();
      expect(out.map((x) => formatHex(x.bytes))).toEqual([formatHex(a), formatHex(b)]);
      expect(out.every((x) => x.crcOk)).toBe(true);
    }
  });

  it('keeps a bad checksum as crcOk:false and garbage between frames as one bad frame', () => {
    const a = stubFrame(1, 5);
    const bad = Uint8Array.from(stubFrame(2, 5));
    bad[bad.length - 1]! ^= 0xff;
    const { f, out } = collect();
    f.push(Uint8Array.from([...a, 0x01, 0x02, 0x03, ...bad, ...a]), 0);
    f.flush();
    expect(out.map((x) => x.crcOk)).toEqual([true, false, false, true]);
    expect(formatHex(out[1]!.bytes)).toBe('01 02 03');
    expect(formatHex(out[2]!.bytes)).toBe(formatHex(bad));
  });

  it('gives up on a half-received frame after the idle time, and keeps going', () => {
    const { f, out } = collect();
    const a = stubFrame(1, 5, 1, 2, 3);
    f.push(a.subarray(0, 4), 0);
    vi.advanceTimersByTime(49);
    expect(out).toHaveLength(0);
    vi.advanceTimersByTime(5);
    expect(out).toHaveLength(1);
    expect(out[0]!.crcOk).toBe(false);
    f.push(a, 100);
    f.flush();
    expect(out).toHaveLength(2);
    expect(out[1]!.crcOk).toBe(true);
  });

  it('timestamps each frame with the arrival of its first byte', () => {
    const { f, out } = collect();
    const a = stubFrame(1, 1);
    f.push(a.subarray(0, 2), 10);
    f.push(a.subarray(2), 12);
    f.push(stubFrame(2, 1), 40);
    f.flush();
    expect(out.map((x) => x.t)).toEqual([10, 40]);
  });

  it('decodes a random stream exactly and never throws', () => {
    let seed = 12345;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    for (let round = 0; round < 40; round++) {
      const sent: Uint8Array[] = [];
      let stream: number[] = [];
      for (let i = 0; i < 20; i++) {
        const fr = stubFrame(
          Math.floor(rnd() * 0x7f),
          Math.floor(rnd() * 250),
          ...Array.from({ length: Math.floor(rnd() * 20) }, () => Math.floor(rnd() * 256)),
        );
        sent.push(fr);
        stream = stream.concat([...fr]);
      }
      const { f, out } = collect();
      const bytes = Uint8Array.from(stream);
      let at = 0;
      while (at < bytes.length) {
        const n = 1 + Math.floor(rnd() * 15);
        f.push(bytes.subarray(at, at + n), at);
        at += n;
      }
      f.flush();
      expect(out.map((x) => formatHex(x.bytes))).toEqual(sent.map((x) => formatHex(x)));
    }
    // arbitrary noise is only reported, never thrown on
    const { f, out } = collect();
    for (let i = 0; i < 200; i++)
      f.push(
        Uint8Array.from({ length: 1 + Math.floor(rnd() * 30) }, () => Math.floor(rnd() * 256)),
        i,
      );
    f.flush();
    expect(out.reduce((n, x) => n + x.bytes.length, 0)).toBeGreaterThan(0);
  });
});

describe('GapFinder', () => {
  it('splits by silence and always reports crcOk', () => {
    const out: FoundFrame[] = [];
    const f = new GapFinder({ bus: DEFAULT_BUS, onFrame: (x) => out.push(x) });
    f.push(Uint8Array.of(1, 2, 3), 0);
    vi.advanceTimersByTime(20);
    f.push(Uint8Array.of(4, 5), 20);
    f.flush();
    expect(out.map((x) => formatHex(x.bytes))).toEqual(['01 02 03', '04 05']);
    expect(out.every((x) => x.crcOk)).toBe(true);
  });
});

describe('a stub protocol end to end', () => {
  const req = stubFrame(3, 7, 1, 2);
  const resp = stubFrame(0x83, 7, 4);
  const chunks: Array<[number, Uint8Array]> = [
    [0, req.subarray(0, 3)],
    [1, req.subarray(3)],
    [5, resp],
    [30, Uint8Array.of(0xee)],
    [31, req],
  ];

  it('pipeline → capture frames → replay gives the same kinds and pairs', () => {
    const live = run(stub, chunks);
    expect(live.frames.map((f) => f.kind)).toEqual(['request', 'response', 'unknown', 'request']);
    expect(live.frames[1]!.pairN).toBe(0);
    expect(live.frames[2]!.crcOk).toBe(false);

    const saved = live.frames.map((f, i) =>
      toCaptureFrame(f, live.decoded[i]!, stub.captureProtocolId),
    );
    expect(saved.every((c) => c.protocol === 'stub')).toBe(true);

    const replayed = analyzeCapture(saved, stub).map((x) => x.frame);
    expect(replayed.map((f) => [f.kind, f.pairN, f.crcOk, f.hex])).toEqual(
      live.frames.map((f) => [f.kind, f.pairN, f.crcOk, f.hex]),
    );
  });
});

describe('raw frames protocol', () => {
  it('shows each burst as one frame with no decoding', () => {
    const { frames } = run(rawGapSniffer, [
      [0, Uint8Array.of(1, 2, 3)],
      [50, Uint8Array.of(4)],
    ]);
    expect(frames.map((f) => f.hex)).toEqual(['01 02 03', '04']);
    expect(frames.every((f) => f.kind === 'unknown' && f.crcOk)).toBe(true);
    expect(frames[0]!.summary).toContain('3 bytes');
  });
});

describe('analyzeCapture for Modbus RTU', () => {
  it('matches what the live pipeline produced', () => {
    const q = appendChecksum(parseHex('01 03 00 00 00 02').bytes, 'crc16-modbus');
    const r = appendChecksum(parseHex('01 03 04 00 01 00 02').bytes, 'crc16-modbus');
    const live = run(modbusRtuSniffer, [
      [0, q],
      [20, r],
    ]);
    const saved = live.frames.map((f, i) => toCaptureFrame(f, live.decoded[i]!));
    const again = analyzeCapture(saved, modbusRtuSniffer).map((x) => x.frame);
    expect(again.map((f) => [f.kind, f.pairN, f.slave, f.fc])).toEqual(
      live.frames.map((f) => [f.kind, f.pairN, f.slave, f.fc]),
    );
    expect(live.frames.map((f) => f.kind)).toEqual(['request', 'response']);
  });
});
