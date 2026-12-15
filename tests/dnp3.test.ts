import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dnp3 } from '../src/protocols/dnp3';
import {
  buildLinkFrame,
  frameLength,
  parseLinkFrame,
  probeLinkFrame,
} from '../src/protocols/dnp3/link';
import { parseFragment, parseObjects, segmentFragment } from '../src/protocols/dnp3/application';
import { Dnp3Outstation } from '../src/transport/dnp3Outstation';
import { MockTransport } from '../src/transport/mock';
import { performExchange } from '../src/protocols/exchange';
import { SnifferPipeline, type SniffFrame } from '../src/modes/sniffer/pipeline';
import { dnp3Sniffer } from '../src/modes/sniffer/dnp3Sniffer';
import { DEFAULT_BUS } from '../src/transport/types';
import { formatHex, parseHex } from '../src/util/hex';

const H = (s: string) => parseHex(s).bytes;

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('DNP3 link layer', () => {
  it('matches the widely published "reset link states" frame', () => {
    // master 1024 → outstation 1, DIR+PRM, function 0: the header CRC E9 21 is a published value
    const f = buildLinkFrame({
      control: { dir: true, prm: true, fcb: false, fcvDfc: false, fn: 0 },
      dest: 1,
      src: 1024,
    });
    expect(formatHex(f)).toBe('05 64 05 C0 01 00 00 04 E9 21');
  });
  it('lengths: 10 + data + 2 per started 16-byte block', () => {
    expect(frameLength(5)).toBe(10);
    expect(frameLength(6)).toBe(13);
    expect(frameLength(5 + 16)).toBe(10 + 16 + 2);
    expect(frameLength(5 + 17)).toBe(10 + 17 + 4);
    expect(frameLength(255)).toBe(10 + 250 + 32);
    expect(frameLength(4)).toBeNull();
  });
  it('round-trips user data of every size, and finds a flipped bit in any block', () => {
    for (let n = 0; n <= 250; n += 7) {
      const data = Uint8Array.from({ length: n }, (_, i) => (i * 31 + n) & 0xff);
      const f = buildLinkFrame({
        control: { dir: true, prm: true, fcb: false, fcvDfc: false, fn: 4 },
        dest: 0x1234,
        src: 0xfffe,
        userData: data,
      });
      const p = parseLinkFrame(f);
      expect(p.ok && p.dataCrcOk && p.length === f.length).toBe(true);
      expect([p.dest, p.src]).toEqual([0x1234, 0xfffe]);
      expect(formatHex(p.userData)).toBe(formatHex(data));
      if (n > 0) {
        const bad = f.slice();
        bad[f.length - 3] = bad[f.length - 3]! ^ 1;
        expect(parseLinkFrame(bad).dataCrcOk).toBe(false);
      }
    }
  });
  it('probe: need-more, garbage, frame, and bad header CRC means resync', () => {
    const f = buildLinkFrame({
      control: { dir: true, prm: true, fcb: false, fcvDfc: false, fn: 4 },
      dest: 1,
      src: 2,
      userData: Uint8Array.of(1, 2, 3),
    });
    expect(probeLinkFrame(f.subarray(0, 4)).kind).toBe('need-more');
    expect(probeLinkFrame(Uint8Array.of(0x06)).kind).toBe('garbage');
    expect(probeLinkFrame(Uint8Array.of(0x05, 0x65)).kind).toBe('garbage');
    expect(probeLinkFrame(f.subarray(0, 12)).kind).toBe('need-more');
    expect(probeLinkFrame(f)).toEqual({ kind: 'frame', length: f.length, crcOk: true });
    const badHead = f.slice();
    badHead[4] = badHead[4]! ^ 1;
    expect(probeLinkFrame(badHead).kind).toBe('garbage');
    const badData = f.slice();
    badData[11] = badData[11]! ^ 1;
    expect(probeLinkFrame(badData)).toMatchObject({ kind: 'frame', crcOk: false });
  });
  it('parse never throws on random bytes', () => {
    let s = 7;
    for (let i = 0; i < 2000; i++) {
      const b = Uint8Array.from(
        { length: i % 60 },
        () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) >> 8) & 0xff,
      );
      if (i % 3 === 0 && b.length > 2) {
        b[0] = 5;
        b[1] = 0x64;
      }
      parseLinkFrame(b);
      dnp3.parse(b);
      parseFragment(b);
      parseObjects(b, 0);
    }
  });
});

describe('DNP3 application layer', () => {
  it('segments long fragments with FIR/FIN and a running sequence', () => {
    const app = new Uint8Array(600).fill(7);
    const segs = segmentFragment(app, 62);
    expect(segs.map((s) => s.length)).toEqual([250, 250, 103]);
    expect(segs.map((s) => s[0]!.toString(16))).toEqual(['7e', '3f', '80']);
  });
  it('decodes binary, analog and counter objects', () => {
    const o = parseObjects(
      H('01 02 00 00 01 81 01  1E 02 00 00 01 01 0A 00 01 CE FF  14 01 07 01 01 E8 03 00 00'),
      0,
    );
    expect(o.problem).toBeUndefined();
    expect(o.blocks.map((b) => b.points.map((p) => p.value))).toEqual([
      ['ON', 'OFF'],
      [10, -50],
      [1000],
    ]);
  });
  it('stops, and says why, at an object it cannot size', () => {
    expect(parseObjects(H('63 09 00 00 00'), 0).problem).toMatch(/g99v9/);
  });
});

describe('DNP3 plugin', () => {
  it('builds an integrity poll that parses back and checks out', () => {
    const f = dnp3.build({ dest: 10, src: 1, message: 0, seq: 3 });
    expect(dnp3.checkIntegrity(f)).toBe(true);
    const p = dnp3.parse(f);
    expect(p.valid).toBe(true);
    expect(p.kind).toBe('request');
    expect(p.fields).toMatchObject({ dest: 10, src: 1, function: 1, appSeq: 3 });
    expect(p.summary).toContain('READ');
    expect(p.summary).toContain('Class data (class 1)');
  });
  it('builds link-only requests', () => {
    const f = dnp3.build({ dest: 10, src: 1, message: 15 });
    expect(f.length).toBe(10);
    expect(dnp3.parse(f).summary).toContain('Request link status');
  });
  it('rejects bad fields', () => {
    expect(() => dnp3.build({ dest: 70000 })).toThrow();
    expect(() => dnp3.build({ message: 18, objects: 'zz' })).toThrow();
  });
  it('reports a damaged frame without throwing', () => {
    const f = dnp3.build({ dest: 10, src: 1, message: 0 });
    f[f.length - 1] = f[f.length - 1]! ^ 0xff;
    const p = dnp3.parse(f);
    expect(p.valid).toBe(false);
    expect(p.integrityOk).toBe(false);
    expect(dnp3.checkIntegrity(f)).toBe(false);
  });
});

describe('mock DNP3 outstation', () => {
  const bus = DEFAULT_BUS;
  it('answers link status and ignores other addresses', () => {
    const o = new Dnp3Outstation({ address: 10 });
    const r = o.handle(dnp3.build({ dest: 10, src: 1, message: 15 }))!;
    expect(dnp3.parse(r).fields).toMatchObject({ linkFunction: 'Link status', src: 10, dest: 1 });
    expect(o.handle(dnp3.build({ dest: 11, src: 1, message: 15 }))).toBeNull();
    expect(o.handle(dnp3.build({ dest: 65535, src: 1, message: 15 }))).toBeNull(); // broadcast: silent
  });
  it('a poll round-trips through the exchange engine and comes back paired', async () => {
    const t = new MockTransport({ mode: 'dnp3', latencyMs: 1 });
    await t.open(bus);
    let cb: ((c: { bytes: Uint8Array; t: number }) => void) | null = null;
    t.onData((c) => cb?.(c));
    const io = {
      send: (b: Uint8Array) => t.write(b),
      onRx: (f: typeof cb) => ((cb = f), () => (cb = null)),
    };
    const req = dnp3.build({ dest: 10, src: 1, message: 0, seq: 5 });
    const pending = performExchange(io as never, dnp3, req, { timeoutMs: 500, retries: 0 });
    await vi.advanceTimersByTimeAsync(50);
    const res = await pending;
    expect(res.status).toBe('ok');
    expect(res.parsed!.fields).toMatchObject({ function: 129, appSeq: 5, src: 10, dest: 1 });
    const objs = res.parsed!.fields.objects as string[];
    expect(objs.join('|')).toMatch(/Binary input.*0=ON, 1=OFF, 2=ON, 3=ON/);
    expect(objs.join('|')).toMatch(/Analog input/);
    expect(objs.join('|')).toMatch(/Counter/);
    await t.close();
  });
  it('unsupported function codes set the IIN bit', () => {
    const o = new Dnp3Outstation({ demo: true });
    const r = o.handle(dnp3.build({ dest: 10, src: 1, message: 18, function: 3, objects: '' }))!;
    expect(dnp3.parse(r).fields.iin).toContain('Function code not supported');
  });
});

describe('DNP3 sniffer', () => {
  function sniff(chunks: Array<[number, Uint8Array]>) {
    const frames: SniffFrame[] = [];
    const p = new SnifferPipeline({
      protocol: dnp3Sniffer,
      bus: DEFAULT_BUS,
      t0: 0,
      onFrame: (f) => frames.push(f),
    });
    let now = 0;
    for (const [t, b] of chunks) {
      vi.advanceTimersByTime(t - now);
      now = t;
      p.push(b, t);
    }
    vi.advanceTimersByTime(1000);
    p.flush();
    return frames;
  }
  it('finds, decodes and pairs a conversation however it is chopped', () => {
    const o = new Dnp3Outstation({ demo: true });
    const req = dnp3.build({ dest: 10, src: 1, message: 0, seq: 2 });
    const res = o.handle(req)!;
    const all = Uint8Array.from([...req, ...res]);
    for (const cut of [1, 7, 10, 13, req.length, req.length + 3, all.length - 1]) {
      const frames = sniff([
        [0, all.subarray(0, cut)],
        [3, all.subarray(cut)],
      ]);
      expect(frames.map((f) => f.kind)).toEqual(['request', 'response']);
      expect(frames[1]!.pairN).toBe(0);
      expect(frames.every((f) => f.crcOk)).toBe(true);
      expect(frames[0]!.slave).toBe(10);
      expect(frames[0]!.fc).toBe(1);
      expect(frames[1]!.fc).toBe(129);
    }
  });
  it('flags a corrupted data block and keeps going', () => {
    const req = dnp3.build({ dest: 10, src: 1, message: 0 });
    const bad = req.slice();
    bad[bad.length - 1] = bad[bad.length - 1]! ^ 1;
    const frames = sniff([[0, Uint8Array.from([...bad, ...req])]]);
    expect(frames.map((f) => f.crcOk)).toEqual([false, true]);
  });
  it('is registered and recognises its captures', async () => {
    const m = await import('../src/modes/sniffer/snifferProtocols');
    expect(m.getSnifferProtocol('dnp3')).toBe(dnp3Sniffer);
    expect(m.snifferProtocolForCapture('dnp3')).toBe(dnp3Sniffer);
  });
});
