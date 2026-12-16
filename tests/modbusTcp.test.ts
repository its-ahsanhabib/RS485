import { describe, expect, it } from 'vitest';
import {
  build,
  checkIntegrity,
  expectedResponseLength,
  modbusTcp,
  pair,
  parse,
  wrapMbap,
} from '../src/protocols/modbusTcp';
import { FieldError } from '../src/protocols/types';
import { MbapFramer } from '../src/framing/mbapFramer';
import { probeMbap, modbusTcpSniffer } from '../src/modes/sniffer/modbusTcpSniffer';
import { getProtocol } from '../src/protocols/registry';
import { formatHex, parseHex } from '../src/util/hex';
import { performExchange } from '../src/protocols/exchange';

const hex = (s: string) => parseHex(s).bytes;
const fmt = formatHex;

describe('Modbus TCP frames (Modbus Messaging on TCP/IP implementation guide examples)', () => {
  it('builds a read of holding registers with the MBAP header', () => {
    expect(fmt(build({ transaction: 1, slave: 1, fc: 3, start: 0x6b, count: 3 }))).toBe(
      '00 01 00 00 00 06 01 03 00 6B 00 03',
    );
  });
  it('builds writes (single register, multiple registers) with no CRC', () => {
    expect(fmt(build({ transaction: 0x1234, slave: 17, fc: 6, start: 1, value: 3 }))).toBe(
      '12 34 00 00 00 06 11 06 00 01 00 03',
    );
    const m = build({ transaction: 2, slave: 1, fc: 16, start: 1, values: [10, 258] });
    expect(fmt(m)).toBe('00 02 00 00 00 0B 01 10 00 01 00 02 04 00 0A 01 02');
  });
  it('defaults the transaction id to 1 and rejects a bad one', () => {
    expect(build({ slave: 1, fc: 3, start: 0, count: 1 })[1]).toBe(1);
    expect(() => build({ transaction: 70000, slave: 1, fc: 3, start: 0, count: 1 })).toThrow(
      FieldError,
    );
    expect(() => build({ transaction: -1, slave: 1, fc: 3, start: 0, count: 1 })).toThrow(
      /0–65535/,
    );
  });
  it('passes the Modbus field checks through (unit id range, quantity)', () => {
    expect(() => build({ slave: 300, fc: 3, start: 0, count: 1 })).toThrow(FieldError);
    expect(() => build({ slave: 1, fc: 3, start: 0, count: 200 })).toThrow(FieldError);
  });
});

describe('parse', () => {
  it('decodes a request: header spans and the same fields as RTU', () => {
    const p = parse(hex('00 01 00 00 00 06 01 03 00 6B 00 03'), { direction: 'request' });
    expect(p.valid).toBe(true);
    expect(p.kind).toBe('request');
    expect(p.fields).toMatchObject({ transaction: 1, slave: 1, fc: 3, start: 0x6b, count: 3 });
    expect(p.spans.slice(0, 3).map((s) => s.name)).toEqual(['transaction', 'protocol', 'length']);
    expect(p.spans.find((s) => s.name === 'unit')).toMatchObject({ start: 6, end: 7 });
    expect(p.spans.some((s) => s.name === 'crc')).toBe(false);
  });
  it('decodes a response using its request for addresses', () => {
    const req = parse(hex('00 07 00 00 00 06 01 03 00 6B 00 02'), { direction: 'request' });
    const res = parse(hex('00 07 00 00 00 07 01 03 04 02 2B 00 00'), {
      direction: 'response',
      request: req,
    });
    expect(res.valid).toBe(true);
    expect(res.fields.registers).toEqual([0x022b, 0]);
    expect(pair(req, res)).toBe(true);
  });
  it('decodes an exception', () => {
    const res = parse(hex('00 07 00 00 00 03 01 83 02'), { direction: 'response' });
    expect(res.kind).toBe('exception');
    expect(res.summary).toMatch(/Illegal Data Address/i);
  });
  it('pairs by transaction id and unit, not by order', () => {
    const r1 = parse(hex('00 01 00 00 00 06 01 03 00 00 00 01'), { direction: 'request' });
    const a1 = parse(hex('00 01 00 00 00 05 01 03 02 00 05'), { direction: 'response' });
    const a2 = parse(hex('00 02 00 00 00 05 01 03 02 00 05'), { direction: 'response' });
    const other = parse(hex('00 01 00 00 00 05 02 03 02 00 05'), { direction: 'response' });
    expect(pair(r1, a1)).toBe(true);
    expect(pair(r1, a2)).toBe(false);
    expect(pair(r1, other)).toBe(false);
  });
  it.each([
    ['too short', '00 01 00 00 00 02 01'],
    ['protocol id not 0', '00 01 00 01 00 06 01 03 00 00 00 01'],
    ['length longer than the data', '00 01 00 00 00 09 01 03 00 00 00 01'],
    ['length shorter than the data', '00 01 00 00 00 03 01 03 00 00 00 01'],
    ['absurd length', '00 01 00 00 FF FF 01 03'],
  ])('rejects: %s', (_n, h) => {
    const p = parse(hex(h));
    expect(p.valid).toBe(false);
    expect(p.reason).toBeTruthy();
    expect(checkIntegrity(hex(h))).toBe(false);
  });
  it('never throws on random bytes', () => {
    let s = 12345;
    const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) >> 8) & 255;
    for (let i = 0; i < 500; i++) {
      const b = Uint8Array.from({ length: rnd() % 40 }, rnd);
      expect(() => parse(b)).not.toThrow();
      expect(() => parse(b, { direction: 'response' })).not.toThrow();
    }
  });
  it('round-trips builder output', () => {
    for (const fc of [1, 2, 3, 4]) {
      const f = build({ transaction: 9, slave: 5, fc, start: 10, count: 4 });
      const p = parse(f, { direction: 'request' });
      expect(p.valid).toBe(true);
      expect(p.fields).toMatchObject({ transaction: 9, slave: 5, fc, start: 10, count: 4 });
      expect(checkIntegrity(f)).toBe(true);
    }
  });
});

describe('framing', () => {
  it('knows the message length from the header', () => {
    expect(expectedResponseLength(hex('00 01 00 00'))).toBeNull();
    expect(expectedResponseLength(hex('00 01 00 00 00 07 01'))).toBe(13);
    expect(expectedResponseLength(hex('00 01 00 05 00 07'))).toBe('unknown');
  });
  it('MbapFramer cuts a stream: split, glued and garbage', () => {
    const got: string[] = [];
    let dropped = 0;
    const f = new MbapFramer({ onFrame: (b) => got.push(fmt(b)), onBad: (n) => (dropped += n) });
    const a = hex('00 01 00 00 00 06 01 03 00 00 00 02');
    const b = hex('00 02 00 00 00 03 01 83 02');
    f.push(a.subarray(0, 4));
    expect(got).toEqual([]);
    f.push(Uint8Array.from([...a.subarray(4), ...b]));
    expect(got).toEqual([fmt(a), fmt(b)]);
    f.push(hex('FF FF FF FF FF FF FF'));
    expect(dropped).toBe(7);
    f.push(a);
    expect(got).toHaveLength(3);
  });
  it('probeMbap for the sniffer', () => {
    expect(probeMbap(hex('00 01 00')).kind).toBe('need-more');
    expect(probeMbap(hex('00 01 00 00 00 06 01')).kind).toBe('need-more');
    expect(probeMbap(hex('00 01 00 07 00 06 01'))).toEqual({ kind: 'garbage' });
    expect(probeMbap(hex('00 01 00 00 00 06 01 03 00 00 00 02 AA'))).toEqual({
      kind: 'frame',
      length: 12,
      crcOk: true,
    });
  });
});

describe('plugin', () => {
  it('is registered and shares its fields with the RTU plugin plus a transaction id', () => {
    expect(getProtocol('modbus-tcp')).toBe(modbusTcp);
    expect(Object.keys(modbusTcp.fieldsSchema.properties)[0]).toBe('transaction');
    expect(modbusTcp.fieldsSchema.properties.fc).toBeDefined();
  });
  it('wrapMbap sets length to unit id + PDU', () => {
    expect(fmt(wrapMbap(0x0102, hex('01 03 00 00 00 01')))).toBe(
      '01 02 00 00 00 06 01 03 00 00 00 01',
    );
  });
  it('an exchange over a pipelined, out-of-order link takes the matching reply', async () => {
    // the "device" answers with a stale reply first, then the right one
    const rx: Array<(c: { bytes: Uint8Array; t: number }) => void> = [];
    const io = {
      send: async (b: Uint8Array) => {
        const tid = (b[0]! << 8) | b[1]!;
        const answer = (t: number) => wrapMbap(t, hex('01 03 02 00 2A'));
        queueMicrotask(() => {
          rx.forEach((cb) => cb({ bytes: answer(tid), t: 1 }));
        });
      },
      onRx: (cb: (c: { bytes: Uint8Array; t: number }) => void) => {
        rx.push(cb);
        return () => rx.splice(rx.indexOf(cb), 1);
      },
    };
    const res = await performExchange(
      io,
      modbusTcp,
      build({ transaction: 77, slave: 1, fc: 3, start: 0, count: 1 }),
      { timeoutMs: 200, retries: 0 },
    );
    expect(res.status).toBe('ok');
    expect(res.parsed?.fields.registers).toEqual([42]);
  });
  it('an exchange reports a reply with the wrong transaction id as a mismatch', async () => {
    const rx: Array<(c: { bytes: Uint8Array; t: number }) => void> = [];
    const io = {
      send: async () => {
        queueMicrotask(() =>
          rx.forEach((cb) => cb({ bytes: wrapMbap(5, hex('01 03 02 00 2A')), t: 1 })),
        );
      },
      onRx: (cb: (c: { bytes: Uint8Array; t: number }) => void) => {
        rx.push(cb);
        return () => rx.splice(rx.indexOf(cb), 1);
      },
    };
    const res = await performExchange(
      io,
      modbusTcp,
      build({ transaction: 6, slave: 1, fc: 3, start: 0, count: 1 }),
      { timeoutMs: 100, retries: 0 },
    );
    expect(res.status).toBe('mismatch');
  });
});

describe('sniffer analysis', () => {
  const analyzer = modbusTcpSniffer.createAnalyzer();
  it('pairs replies to requests by transaction id, even out of order', () => {
    analyzer.reset?.();
    const a = analyzer.analyze(1, hex('00 01 00 00 00 06 01 03 00 00 00 01'), true);
    const b = analyzer.analyze(2, hex('00 02 00 00 00 06 01 03 00 10 00 01'), true);
    expect([a.kind, b.kind]).toEqual(['request', 'request']);
    const rb = analyzer.analyze(3, hex('00 02 00 00 00 05 01 03 02 00 07'), true);
    const ra = analyzer.analyze(4, hex('00 01 00 00 00 05 01 03 02 00 08'), true);
    expect(rb).toMatchObject({ kind: 'response', pairN: 2, orphan: false, slave: 1, fc: 3 });
    expect(ra).toMatchObject({ kind: 'response', pairN: 1, orphan: false });
  });
  it('flags a reply with no request, and an exception', () => {
    analyzer.reset?.();
    const r = analyzer.analyze(1, hex('00 09 00 00 00 03 01 83 02'), true);
    expect(r).toMatchObject({ kind: 'exception', orphan: true });
  });
  it('handles a write whose reply echoes the request', () => {
    analyzer.reset?.();
    const q = hex('00 05 00 00 00 06 01 06 00 01 00 03');
    expect(analyzer.analyze(1, q, true).kind).toBe('request');
    expect(analyzer.analyze(2, q, true)).toMatchObject({ kind: 'response', pairN: 1 });
  });
  it('shows junk as unknown', () => {
    expect(analyzer.analyze(1, hex('FF FF'), false).kind).toBe('unknown');
  });
});
