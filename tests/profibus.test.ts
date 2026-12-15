import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { profibusDp } from '../src/protocols/profibus';
import {
  buildTelegram,
  fcRequest,
  parseTelegram,
  probeTelegram,
} from '../src/protocols/profibus/telegram';
import { parseDiagnosis, parseGlobalControl, parseSetPrm } from '../src/protocols/profibus/dp';
import { ProfibusSlave } from '../src/transport/profibusSlave';
import { MockTransport } from '../src/transport/mock';
import { performExchange } from '../src/protocols/exchange';
import { SnifferPipeline, type SniffFrame } from '../src/modes/sniffer/pipeline';
import { profibusSniffer } from '../src/modes/sniffer/profibusSniffer';
import { analyzeCapture } from '../src/modes/sniffer/replayCapture';
import { toCaptureFrame } from '../src/modes/sniffer/recorder';
import { getSnifferProtocol } from '../src/modes/sniffer/snifferProtocols';
import { validateCustomDefinition } from '../src/protocols/custom';
import { DEFAULT_BUS } from '../src/transport/types';
import { formatHex, parseHex } from '../src/util/hex';

const H = (s: string) => parseHex(s).bytes;
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('PROFIBUS telegrams', () => {
  it('SD1: 10 DA SA FC FCS 16, FCS = sum mod 256', () => {
    const t = buildTelegram({ kind: 'SD1', dest: 3, src: 2, fc: 0x49 });
    expect(formatHex(t)).toBe('10 03 02 49 4E 16');
    expect(parseTelegram(t)).toMatchObject({ ok: true, integrityOk: true, length: 6 });
  });
  it('token and short acknowledge', () => {
    expect(formatHex(buildTelegram({ kind: 'SD4', dest: 3, src: 2 }))).toBe('DC 03 02');
    expect(formatHex(buildTelegram({ kind: 'SC' }))).toBe('E5');
    expect(profibusDp.parse(H('DC 03 02')).summary).toBe('Token 2 → 3');
    expect(profibusDp.parse(H('E5')).summary).toContain('Short acknowledge');
  });
  it('SD2 with SAPs: length counts DA…data, SAP bit set on both addresses', () => {
    const t = buildTelegram({ kind: 'SD2', dest: 3, src: 2, fc: 0x5d, dsap: 59, ssap: 62 });
    expect(formatHex(t)).toBe('68 05 05 68 83 82 5D 3B 3E DB 16');
    const p = parseTelegram(t).telegram!;
    expect(p).toMatchObject({
      kind: 'SD2',
      dest: 3,
      src: 2,
      dsap: 59,
      ssap: 62,
      destExt: true,
      srcExt: true,
    });
  });
  it('SD2 without SAPs (data exchange) and SD3', () => {
    const t = buildTelegram({ kind: 'SD2', dest: 3, src: 2, fc: 0x5d, data: H('01 02 03') });
    expect(t[1]).toBe(6);
    expect(parseTelegram(t).telegram).toMatchObject({ dsap: null, dest: 3 });
    expect(formatHex(parseTelegram(t).telegram!.data)).toBe('01 02 03');
    const s3 = buildTelegram({
      kind: 'SD3',
      dest: 3,
      src: 2,
      fc: 0x5d,
      data: H('01 02 03 04 05 06 07 08'),
    });
    expect(s3.length).toBe(14);
    expect(parseTelegram(s3).integrityOk).toBe(true);
    expect(() => buildTelegram({ kind: 'SD3', dest: 1, src: 1, data: H('01') })).toThrow();
  });
  it('round-trips data of all sizes and spots one flipped bit anywhere in the checked bytes', () => {
    for (const n of [0, 1, 2, 20, 100, 244]) {
      const data = Uint8Array.from({ length: n }, (_, i) => (i * 13 + n) & 0xff);
      const t = buildTelegram({ kind: 'SD2', dest: 5, src: 1, fc: 0x7d, data });
      expect(parseTelegram(t)).toMatchObject({ ok: true, integrityOk: true, length: t.length });
      const bad = t.slice();
      bad[7 + (n >> 1)] = bad[7 + (n >> 1)]! ^ 0x04;
      expect(parseTelegram(bad).integrityOk).toBe(false);
    }
  });
  it('probe: need-more, garbage, frame, bad FCS kept', () => {
    const t = buildTelegram({ kind: 'SD2', dest: 3, src: 2, fc: 0x5d, data: H('01 02') });
    expect(probeTelegram(t.subarray(0, 3)).kind).toBe('need-more');
    expect(probeTelegram(H('01')).kind).toBe('garbage');
    expect(probeTelegram(H('68 05 06')).kind).toBe('garbage');
    expect(probeTelegram(H('68 02 02 68')).kind).toBe('garbage');
    expect(probeTelegram(t)).toEqual({ kind: 'frame', length: t.length, crcOk: true });
    const bad = t.slice();
    bad[t.length - 2] = bad[t.length - 2]! ^ 1;
    expect(probeTelegram(bad)).toMatchObject({ kind: 'frame', crcOk: false });
    expect(probeTelegram(H('E5'))).toEqual({ kind: 'frame', length: 1, crcOk: true });
  });
  it('never throws on random bytes', () => {
    let s = 5;
    for (let i = 0; i < 3000; i++) {
      const b = Uint8Array.from(
        { length: i % 30 },
        () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) >> 8) & 0xff,
      );
      if (i % 2 === 0 && b.length) b[0] = [0x10, 0x68, 0xa2, 0xdc, 0xe5][i % 5]!;
      parseTelegram(b);
      probeTelegram(b);
      profibusDp.parse(b);
    }
  });
});

describe('DP services', () => {
  it('decodes Slave_Diag, Set_Prm and Global_Control data', () => {
    expect(parseDiagnosis(H('02 05 00 FF 12 34'))).toMatchObject({
      status1: ['Station_Not_Ready'],
      status2: ['Prm_Req'],
      masterAddress: null,
      identNumber: 0x1234,
    });
    expect(parseSetPrm(H('88 0A 01 0B 12 34 00'))).toMatchObject({
      lockRequest: true,
      watchdog: true,
      wdFact1: 10,
      minTsdr: 11,
      identNumber: 0x1234,
    });
    expect(parseGlobalControl(H('28 00'))).toEqual({ commands: ['Freeze', 'Sync'], group: 0 });
  });
  it('the plugin builds each message and parses it back to the same service', () => {
    const names: Array<[number, string]> = [
      [3, 'Slave_Diag'],
      [4, 'Set_Prm'],
      [5, 'Chk_Cfg'],
      [6, 'Global_Control'],
      [7, 'Get_Cfg'],
      [8, 'Rd_Inp'],
      [9, 'Rd_Outp'],
    ];
    for (const [message, service] of names) {
      const f = profibusDp.build({ dest: 3, src: 2, message, data: '11' });
      expect(profibusDp.checkIntegrity(f)).toBe(true);
      const p = profibusDp.parse(f);
      expect(p.valid).toBe(true);
      expect(p.fields.service).toBe(service);
    }
    const dx = profibusDp.parse(profibusDp.build({ dest: 3, src: 2, message: 2, data: '01 02' }));
    expect(dx.fields.service).toBe('Data_Exchange');
    expect(profibusDp.parse(profibusDp.build({ message: 1 })).summary).toContain(
      'Request FDL status',
    );
  });
  it('rejects bad fields and flags damage', () => {
    expect(() => profibusDp.build({ dest: 200 })).toThrow();
    expect(() => profibusDp.build({ message: 2, data: 'zz' })).toThrow();
    const f = profibusDp.build({ message: 3 });
    f[f.length - 2] = f[f.length - 2]! ^ 1;
    expect(profibusDp.parse(f)).toMatchObject({ valid: false, integrityOk: false });
  });
  it('request function codes: SRD high with FCV and FCB', () => {
    expect(fcRequest(13)).toBe(0x5d);
    expect(fcRequest(13, true)).toBe(0x7d);
    expect(fcRequest(9, false, false)).toBe(0x49);
  });
});

describe('PROFIBUS slave and exchange', () => {
  const io = (t: MockTransport) => {
    let cb: ((c: { bytes: Uint8Array; t: number }) => void) | null = null;
    t.onData((c) => cb?.(c));
    return {
      send: (b: Uint8Array) => t.write(b),
      onRx: (f: typeof cb) => ((cb = f), () => (cb = null)),
    };
  };
  it('walks diagnosis → parameters → configuration → data exchange', async () => {
    const t = new MockTransport({ mode: 'profibus', latencyMs: 1 });
    await t.open({ ...DEFAULT_BUS, baudRate: 187500, parity: 'even' });
    const link = io(t);
    const ask = async (fields: Record<string, unknown>) => {
      const p = performExchange(
        link as never,
        profibusDp,
        profibusDp.build({ dest: 3, src: 2, ...fields }),
        { timeoutMs: 100, retries: 0 },
      );
      await vi.advanceTimersByTimeAsync(300);
      return p;
    };
    const status = await ask({ message: 1 });
    expect(status.status).toBe('ok');
    expect(status.parsed!.summary).toContain('OK (slave)');
    expect((await ask({ message: 3 })).parsed!.fields.status2).toContain('Prm_Req');
    expect((await ask({ message: 2, data: '01' })).status).toBe('timeout'); // not parameterised yet: silence
    expect((await ask({ message: 4, identNumber: 0x1234 })).parsed!.summary).toContain(
      'Short acknowledge',
    );
    expect((await ask({ message: 5, data: '11' })).status).toBe('ok');
    const diag = await ask({ message: 3 });
    expect(diag.parsed!.fields).toMatchObject({
      status1: [],
      masterAddress: 2,
      identNumber: '0x1234',
    });
    const dx = await ask({ message: 2, data: 'AA' });
    expect(dx.status).toBe('ok');
    expect(dx.parsed!.fields).toMatchObject({ service: 'Data_Exchange', dataBytes: 2 });
    await t.close();
  });
  it('a wrong ident number is a parameter fault; wrong config is a config fault; other addresses are ignored', () => {
    const s = new ProfibusSlave();
    s.handle(profibusDp.build({ dest: 3, src: 2, message: 4, identNumber: 0x9999 }));
    const d = parseDiagnosis(
      parseTelegram(s.handle(profibusDp.build({ dest: 3, src: 2, message: 3 }))!).telegram!.data,
    )!;
    expect(d.status1).toContain('Prm_Fault');
    s.handle(profibusDp.build({ dest: 3, src: 2, message: 5, data: '22' }));
    expect(s.handle(profibusDp.build({ dest: 4, src: 2, message: 3 }))).toBeNull();
    expect(s.handle(profibusDp.build({ dest: 3, src: 2, message: 0 }))).toBeNull();
  });
});

describe('PROFIBUS sniffer', () => {
  function sniff(chunks: Array<[number, Uint8Array]>) {
    const frames: SniffFrame[] = [];
    const decoded: Array<Record<string, unknown> | null> = [];
    const p = new SnifferPipeline({
      protocol: profibusSniffer,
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
  const slave = new ProfibusSlave();
  const mk = (f: Record<string, unknown>) => profibusDp.build({ dest: 3, src: 2, ...f });
  const out: Uint8Array[] = [buildTelegram({ kind: 'SD4', dest: 2, src: 2 })];
  for (const f of [
    { message: 1 },
    { message: 3 },
    { message: 4 },
    { message: 5, data: '11' },
    { message: 2, data: '01' },
  ]) {
    const req = mk(f);
    out.push(req);
    const res = slave.handle(req);
    if (res) out.push(res);
  }
  const stream = Uint8Array.from(out.flatMap((x) => [...x]));

  it('finds, decodes and pairs a start-up however it is chopped', () => {
    const ref = sniff([[0, stream]]);
    expect(ref.frames.map((f) => f.crcOk)).toEqual(ref.frames.map(() => true));
    expect(ref.frames.length).toBe(out.length);
    for (const cut of [1, 4, 7, 10, 25, stream.length - 2]) {
      const { frames } = sniff([
        [0, stream.subarray(0, cut)],
        [2, stream.subarray(cut)],
      ]);
      expect(frames.map((f) => [f.kind, f.pairN, f.hex])).toEqual(
        ref.frames.map((f) => [f.kind, f.pairN, f.hex]),
      );
    }
    const kinds = ref.frames.map((f) => f.kind);
    expect(kinds.filter((k) => k === 'response').length).toBe(5); // status, diag, prm ack, cfg ack, data
    expect(ref.frames.filter((f) => f.pairN !== null).length).toBe(5);
    expect(ref.frames.some((f) => f.summary.includes('Set_Prm'))).toBe(true);
  });
  it('keeps a bad FCS as BAD and resyncs', () => {
    const bad = mk({ message: 3 });
    bad[bad.length - 2] = bad[bad.length - 2]! ^ 1;
    const { frames } = sniff([[0, Uint8Array.from([0x99, ...bad, ...mk({ message: 3 })])]]);
    expect(frames.map((f) => f.crcOk)).toEqual([false, false, true]);
  });
  it('is registered and replays its captures the same', () => {
    expect(getSnifferProtocol('profibus-dp')).toBe(profibusSniffer);
    const live = sniff([[0, stream]]);
    const saved = live.frames.map((f, i) =>
      toCaptureFrame(f, live.decoded[i]!, profibusSniffer.captureProtocolId),
    );
    const again = analyzeCapture(saved, profibusSniffer).map((x) => x.frame);
    expect(again.map((f) => [f.kind, f.pairN, f.crcOk])).toEqual(
      live.frames.map((f) => [f.kind, f.pairN, f.crcOk]),
    );
  });
});

describe('built-in ids are reserved for custom protocols', () => {
  it.each(['dnp3', 'bacnet-mstp', 'profibus-dp'])('%s', (id) => {
    const problems = validateCustomDefinition({ id, name: 'x', framing: {}, fields: [] });
    expect(problems.join(' ')).toContain('built-in');
  });
});
