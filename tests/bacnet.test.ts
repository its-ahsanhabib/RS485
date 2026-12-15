import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bacnetMstp } from '../src/protocols/bacnet';
import { buildMstpFrame, parseMstpFrame, probeMstpFrame } from '../src/protocols/bacnet/mstp';
import { parseApdu, parseNpdu, readTag, renderTags } from '../src/protocols/bacnet/apdu';
import { BacnetNode } from '../src/transport/bacnetNode';
import { MockTransport } from '../src/transport/mock';
import { performExchange } from '../src/protocols/exchange';
import { SnifferPipeline, type SniffFrame } from '../src/modes/sniffer/pipeline';
import { bacnetSniffer } from '../src/modes/sniffer/bacnetSniffer';
import { analyzeCapture } from '../src/modes/sniffer/replayCapture';
import { toCaptureFrame } from '../src/modes/sniffer/recorder';
import { getSnifferProtocol } from '../src/modes/sniffer/snifferProtocols';
import { DEFAULT_BUS } from '../src/transport/types';
import { formatHex, parseHex } from '../src/util/hex';

const H = (s: string) => parseHex(s).bytes;
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('MS/TP frame layer', () => {
  it('header CRC 0x90 for the published header 06 7F 02 00 1D', () => {
    const f = buildMstpFrame({ type: 6, dest: 0x7f, src: 2, data: new Uint8Array(0x1d).fill(0) });
    expect(formatHex(f.subarray(0, 8))).toBe('55 FF 06 7F 02 00 1D 90');
    expect(parseMstpFrame(f)).toMatchObject({
      ok: true,
      dataCrcOk: true,
      type: 6,
      dest: 0x7f,
      src: 2,
    });
  });
  it('token and poll-for-master frames carry no data and no data CRC', () => {
    const t = buildMstpFrame({ type: 0, dest: 4, src: 3 });
    expect(t.length).toBe(8);
    expect(parseMstpFrame(t)).toMatchObject({ ok: true, type: 0, dest: 4, src: 3 });
    expect(bacnetMstp.parse(t).summary).toBe('Token 3 → 4');
  });
  it('round-trips data of all sizes and spots a flipped bit', () => {
    for (const n of [1, 2, 17, 100, 501]) {
      const data = Uint8Array.from({ length: n }, (_, i) => (i * 7 + n) & 0xff);
      const f = buildMstpFrame({ type: 5, dest: 1, src: 2, data });
      const p = parseMstpFrame(f);
      expect(p.ok && p.dataCrcOk && p.length === f.length).toBe(true);
      expect(formatHex(p.data)).toBe(formatHex(data));
      const bad = f.slice();
      bad[9] = bad[9]! ^ 1;
      expect(parseMstpFrame(bad).dataCrcOk).toBe(false);
    }
    expect(() => buildMstpFrame({ type: 5, dest: 1, src: 2, data: new Uint8Array(502) })).toThrow();
  });
  it('probe: need-more, garbage (bad header CRC resyncs), frame, bad data CRC kept', () => {
    const f = buildMstpFrame({ type: 6, dest: 255, src: 1, data: H('01 00 10 08') });
    expect(probeMstpFrame(f.subarray(0, 5)).kind).toBe('need-more');
    expect(probeMstpFrame(Uint8Array.of(0x56)).kind).toBe('garbage');
    expect(probeMstpFrame(f.subarray(0, 12)).kind).toBe('need-more');
    expect(probeMstpFrame(f)).toEqual({ kind: 'frame', length: f.length, crcOk: true });
    const h = f.slice();
    h[3] = h[3]! ^ 1;
    expect(probeMstpFrame(h).kind).toBe('garbage');
    const d = f.slice();
    d[9] = d[9]! ^ 1;
    expect(probeMstpFrame(d)).toMatchObject({ kind: 'frame', crcOk: false });
  });
  it('never throws on random bytes', () => {
    let s = 99;
    for (let i = 0; i < 2000; i++) {
      const b = Uint8Array.from(
        { length: i % 40 },
        () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) >> 8) & 0xff,
      );
      if (i % 3 === 0 && b.length > 1) {
        b[0] = 0x55;
        b[1] = 0xff;
      }
      parseMstpFrame(b);
      bacnetMstp.parse(b);
      parseNpdu(b);
      parseApdu(b, 0);
      renderTags(b, 0);
      readTag(b, 0);
    }
  });
});

describe('NPDU / APDU decoding of standard encodings', () => {
  it('Who-Is broadcast: 01 20 FF FF 00 FF 10 08', () => {
    const d = H('01 20 FF FF 00 FF 10 08');
    const n = parseNpdu(d)!;
    expect(n.dest).toEqual({ network: 0xffff, address: 'broadcast' });
    expect(n.hopCount).toBe(255);
    expect(parseApdu(d, n.at)).toMatchObject({ serviceName: 'Who-Is', text: 'all devices' });
  });
  it('Who-Is with a range', () => {
    const d = H('01 20 FF FF 00 FF 10 08 09 0A 1A 01 F4');
    expect(parseApdu(d, 6)!.text).toBe('devices 10..500');
  });
  it('I-Am for device 1001', () => {
    const d = H('01 20 FF FF 00 FF 10 00 C4 02 00 03 E9 22 05 C4 91 00 21 0F');
    const a = parseApdu(d, 6)!;
    expect(a.serviceName).toBe('I-Am');
    expect(a.fields).toMatchObject({
      device: 'device,1001',
      maxApdu: 1476,
      segmentation: 0,
      vendorId: 15,
    });
  });
  it('ReadProperty request and its complex ACK', () => {
    const req = H('01 04 00 05 01 0C 0C 00 00 00 01 19 55');
    const r = parseApdu(req, 2)!;
    expect(r).toMatchObject({ serviceName: 'ReadProperty', invokeId: 1 });
    expect(r.fields).toMatchObject({ object: 'analog-input,1', property: 'present-value' });
    const ack = H('01 00 30 01 0C 0C 00 00 00 01 19 55 3E 44 42 90 00 00 3F');
    const a = parseApdu(ack, 2)!;
    expect(a).toMatchObject({ type: 3, serviceName: 'ReadProperty', invokeId: 1 });
    expect(a.fields.value).toBe('72');
  });
});

describe('BACnet plugin', () => {
  it('builds Who-Is exactly as the standard encodes it', () => {
    const f = bacnetMstp.build({ dest: 255, src: 1, message: 4 });
    expect(formatHex(parseMstpFrame(f).data)).toBe('01 20 FF FF 00 FF 10 08');
    expect(bacnetMstp.checkIntegrity(f)).toBe(true);
  });
  it('builds I-Am as the standard encodes it', () => {
    const f = bacnetMstp.build({ message: 6, src: 3, deviceInstance: 1001, vendorId: 15 });
    expect(formatHex(parseMstpFrame(f).data)).toBe(
      '01 20 FF FF 00 FF 10 00 C4 02 00 03 E9 22 05 C4 91 03 21 0F',
    );
  });
  it('builds ReadProperty and WriteProperty that decode back', () => {
    const r = bacnetMstp.build({
      dest: 5,
      src: 1,
      message: 7,
      objectType: 0,
      objectInstance: 1,
      property: 85,
      invokeId: 9,
    });
    expect(formatHex(parseMstpFrame(r).data)).toBe('01 04 00 05 09 0C 0C 00 00 00 01 19 55');
    const w = bacnetMstp.parse(
      bacnetMstp.build({
        dest: 5,
        src: 1,
        message: 8,
        objectType: 2,
        objectInstance: 3,
        property: 85,
        value: 21.5,
        priority: 8,
        invokeId: 2,
      }),
    );
    expect(w.fields).toMatchObject({
      service: 'WriteProperty',
      object: 'analog-value,3',
      property: 'present-value',
      value: '21.5',
    });
    expect(w.valid).toBe(true);
  });
  it('rejects bad fields', () => {
    expect(() => bacnetMstp.build({ dest: 300 })).toThrow();
    expect(() => bacnetMstp.build({ message: 5, lowLimit: 10, highLimit: 1 })).toThrow();
    expect(() => bacnetMstp.build({ message: 10, data: 'zz' })).toThrow();
  });
  it('flags damage without throwing', () => {
    const f = bacnetMstp.build({ message: 4, src: 1 });
    f[f.length - 1] = f[f.length - 1]! ^ 1;
    const p = bacnetMstp.parse(f);
    expect(p.valid).toBe(false);
    expect(p.integrityOk).toBe(false);
  });
});

describe('experimental BACnet node', () => {
  const io = (t: MockTransport) => {
    let cb: ((c: { bytes: Uint8Array; t: number }) => void) | null = null;
    t.onData((c) => cb?.(c));
    return {
      send: (b: Uint8Array) => t.write(b),
      onRx: (f: typeof cb) => ((cb = f), () => (cb = null)),
    };
  };
  async function ask(fields: Record<string, unknown>) {
    const t = new MockTransport({ mode: 'bacnet', latencyMs: 1 });
    await t.open(DEFAULT_BUS);
    const p = performExchange(io(t) as never, bacnetMstp, bacnetMstp.build(fields), {
      timeoutMs: 500,
      retries: 0,
    });
    await vi.advanceTimersByTimeAsync(50);
    const res = await p;
    await t.close();
    return res;
  }
  it('answers Poll For Master', async () => {
    const r = await ask({ dest: 5, src: 1, message: 1 });
    expect(r.status).toBe('ok');
    expect(r.parsed!.fields.typeName).toBe('Reply To Poll For Master');
  });
  it('answers ReadProperty (object-name, present-value) and errors on unknowns', async () => {
    const name = await ask({
      dest: 5,
      src: 1,
      message: 7,
      objectType: 8,
      objectInstance: 1001,
      property: 77,
      invokeId: 4,
    });
    expect(name.status).toBe('ok');
    expect(name.parsed!.fields).toMatchObject({
      invokeId: 4,
      property: 'object-name',
      value: '"RS485 Toolkit demo"',
    });
    const pv = await ask({
      dest: 5,
      src: 1,
      message: 7,
      objectType: 2,
      objectInstance: 1,
      property: 85,
      invokeId: 5,
    });
    expect(pv.parsed!.fields.value).toBe('21.5');
    const unk = await ask({
      dest: 5,
      src: 1,
      message: 7,
      objectType: 0,
      objectInstance: 77,
      property: 85,
      invokeId: 6,
    });
    expect(unk.parsed!.fields).toMatchObject({ apduType: 'Error', invokeId: 6 });
  });
  it('stays silent for other MACs and answers a Who-Is only when handed the token', () => {
    const n = new BacnetNode({ mac: 5 });
    expect(n.handle(bacnetMstp.build({ dest: 6, src: 1, message: 1 }))).toBeNull();
    expect(n.handle(bacnetMstp.build({ dest: 255, src: 1, message: 4 }))).toBeNull();
    const out = n.handle(buildMstpFrame({ type: 0, dest: 5, src: 1 }))!;
    expect(bacnetMstp.parse(out).fields).toMatchObject({ service: 'I-Am' });
    expect(parseMstpFrame(n.handle(buildMstpFrame({ type: 0, dest: 5, src: 1 }))!).type).toBe(0); // nothing queued: token back
  });
});

describe('BACnet sniffer', () => {
  function sniff(chunks: Array<[number, Uint8Array]>) {
    const frames: SniffFrame[] = [];
    const decoded: Array<Record<string, unknown> | null> = [];
    const p = new SnifferPipeline({
      protocol: bacnetSniffer,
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
    vi.advanceTimersByTime(1000);
    p.flush();
    return { frames, decoded };
  }
  const node = new BacnetNode({ mac: 5 });
  const pfm = bacnetMstp.build({ dest: 5, src: 1, message: 1 });
  const reply = node.handle(pfm)!;
  const rp = bacnetMstp.build({
    dest: 5,
    src: 1,
    message: 7,
    objectType: 2,
    objectInstance: 1,
    property: 85,
    invokeId: 7,
  });
  const rpAck = node.handle(rp)!;
  const token = buildMstpFrame({ type: 0, dest: 2, src: 1 });
  const stream = Uint8Array.from([...token, ...pfm, ...reply, ...rp, ...rpAck]);

  it('finds, decodes and pairs a bus conversation however it is chopped', () => {
    for (const cut of [1, 5, 8, 9, 20, 31, stream.length - 1]) {
      const { frames } = sniff([
        [0, stream.subarray(0, cut)],
        [2, stream.subarray(cut)],
      ]);
      expect(frames.map((f) => f.kind)).toEqual([
        'request',
        'request',
        'response',
        'request',
        'response',
      ]);
      expect(frames[2]!.pairN).toBe(1);
      expect(frames[4]!.pairN).toBe(3);
      expect(frames.every((f) => f.crcOk)).toBe(true);
      expect(frames[3]!.summary).toContain('ReadProperty');
    }
  });
  it('keeps a bad data CRC as BAD and resyncs after junk', () => {
    const bad = rp.slice();
    bad[bad.length - 1] = bad[bad.length - 1]! ^ 1;
    const { frames } = sniff([[0, Uint8Array.from([0xff, 0x00, ...bad, ...token])]]);
    expect(frames.map((f) => f.crcOk)).toEqual([false, false, true]);
  });
  it('is registered and replays its captures the same', () => {
    expect(getSnifferProtocol('bacnet-mstp')).toBe(bacnetSniffer);
    const live = sniff([[0, stream]]);
    const saved = live.frames.map((f, i) =>
      toCaptureFrame(f, live.decoded[i]!, bacnetSniffer.captureProtocolId),
    );
    const again = analyzeCapture(saved, bacnetSniffer).map((x) => x.frame);
    expect(again.map((f) => [f.kind, f.pairN, f.crcOk])).toEqual(
      live.frames.map((f) => [f.kind, f.pairN, f.crcOk]),
    );
  });
});
