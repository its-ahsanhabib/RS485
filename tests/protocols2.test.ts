import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { crc16Ccitt } from '../src/crc/crc16ccitt';
import { crc8, sum8, xor8 } from '../src/crc/checksum8';
import { crc16Modbus } from '../src/crc/crc16modbus';
import { DelimiterFramer, findDelimitedFrame, indexOfBytes } from '../src/framing/delimiterFramer';
import {
  ASCII_DELIMITERS,
  aduToAscii,
  asciiToRtu,
  asText,
  checkIntegrity as asciiCheck,
  decodeAscii,
  expectedResponseLength as asciiExpected,
  modbusAscii,
  parse as asciiParse,
  rtuToAscii,
} from '../src/protocols/modbusAscii';
import { modbusRtu } from '../src/protocols/modbusRtu';
import {
  ACTIONS,
  buildD,
  buildP,
  checkD,
  checkP,
  describeCommand,
  parseD,
  parseP,
  pelcoD,
  pelcoP,
} from '../src/protocols/pelcoD';
import { performExchange } from '../src/protocols/exchange';
import { coerceFields, defaultRaw } from '../src/protocols/schemaForm';
import { FieldError } from '../src/protocols/types';
import { MockTransport } from '../src/transport/mock';
import { DEFAULT_BUS } from '../src/transport/types';
import { formatHex, parseHex } from '../src/util/hex';

const bytes = (s: string) => Uint8Array.from(Array.from(s, (c) => c.charCodeAt(0)));
const H = (b: Uint8Array) => formatHex(b);
const hex = (s: string) => parseHex(s).bytes;
const text = (b: Uint8Array) => String.fromCharCode(...b);

describe('more checksums (published check values, input "123456789")', () => {
  const v = new TextEncoder().encode('123456789');
  it('CRC-16/CCITT-FALSE = 0x29B1, CRC-16/MODBUS = 0x4B37, CRC-8 = 0xF4', () => {
    expect(crc16Ccitt(v)).toBe(0x29b1);
    expect(crc16Modbus(v)).toBe(0x4b37);
    expect(crc8(v)).toBe(0xf4);
  });
  it('sum8 / xor8 / empty input', () => {
    expect(sum8(v)).toBe(0xdd); // 0x1DD mod 256
    expect(xor8(v)).toBe(0x31);
    expect(crc16Ccitt(new Uint8Array(0))).toBe(0xffff);
    expect(crc8(new Uint8Array(0))).toBe(0);
  });
  it('CRC-8 and CCITT detect a flipped bit', () => {
    const w = Uint8Array.from(v);
    w[3] = w[3]! ^ 0x10;
    expect(crc8(w)).not.toBe(0xf4);
    expect(crc16Ccitt(w)).not.toBe(0x29b1);
  });
});

describe('delimiter framer', () => {
  const D = ASCII_DELIMITERS;
  const collect = (
    chunks: Uint8Array[],
    opts: Partial<ConstructorParameters<typeof DelimiterFramer>[0]> = {},
  ) => {
    const frames: string[] = [];
    const junk: string[] = [];
    const f = new DelimiterFramer({
      ...D,
      onFrame: (x) => frames.push(text(x)),
      onGarbage: (x) => junk.push(text(x)),
      ...opts,
    });
    chunks.forEach((c) => f.push(c));
    return { frames, junk, f };
  };

  it('finds frames in one chunk, several chunks, and split anywhere (even inside the CR LF)', () => {
    const wire = ':0103000000\r\n:AB\r\n';
    for (let cut = 1; cut < wire.length; cut++) {
      const { frames } = collect([bytes(wire.slice(0, cut)), bytes(wire.slice(cut))]);
      expect(frames, `cut at ${cut}`).toEqual([':0103000000\r\n', ':AB\r\n']);
    }
    expect(collect([...bytes(wire)].map((b) => Uint8Array.of(b))).frames).toEqual([
      ':0103000000\r\n',
      ':AB\r\n',
    ]);
  });

  it('noise before a start marker is reported, not mixed into a frame', () => {
    const { frames, junk } = collect([bytes('xx\x00zz:0A\r\n')]);
    expect(frames).toEqual([':0A\r\n']);
    expect(junk.join('')).toBe('xx\x00zz');
  });

  it('a new start marker inside an unfinished frame wins (the first was cut short)', () => {
    expect(collect([bytes(':01 03 :0102\r\n')]).frames).toEqual([':0102\r\n']);
  });

  it('keeps a partial frame until it completes; abandons an overlong one', () => {
    const { frames, f } = collect([bytes(':0102')]);
    expect(frames).toEqual([]);
    expect(f.pending).toBe(5);
    f.push(bytes('03\r\n'));
    expect(frames).toEqual([':010203\r\n']);
    const big = collect([bytes(':' + 'A'.repeat(100))], { maxLength: 50 });
    expect(big.frames).toEqual([]);
    expect(big.f.pending).toBe(0);
    expect(big.junk.join('')).toContain('AAAA');
  });

  it('works with only an end marker', () => {
    const frames: string[] = [];
    const f = new DelimiterFramer({ end: bytes('\n'), onFrame: (x) => frames.push(text(x)) });
    f.push(bytes('abc\nde'));
    f.push(bytes('f\n'));
    expect(frames).toEqual(['abc\n', 'def\n']);
  });

  it('findDelimitedFrame / indexOfBytes', () => {
    expect(findDelimitedFrame(bytes('zz:AB\r\nrest'), D)).toEqual({ offset: 2, length: 5 });
    expect(findDelimitedFrame(bytes(':AB\r'), D)).toBeNull();
    expect(findDelimitedFrame(bytes('AB\r\n'), D)).toBeNull(); // no start marker
    expect(indexOfBytes(bytes('abcabc'), bytes('ca'))).toBe(2);
    expect(indexOfBytes(bytes('abc'), bytes('x'))).toBe(-1);
    expect(indexOfBytes(bytes('abcabc'), bytes('abc'), 1)).toBe(3);
  });
});

describe('Modbus ASCII', () => {
  const frame = (s: string) => bytes(s + '\r\n');

  describe("published example frames (the Modbus-over-serial examples: LRC = two's complement of the byte sum)", () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ slave: 17, fc: 3, start: 107, count: 3 }, ':1103006B00037E'],
      [{ slave: 17, fc: 1, start: 19, count: 37 }, ':110100130025B6'],
      [{ slave: 1, fc: 3, start: 0, count: 1 }, ':010300000001FB'],
    ];
    for (const [fields, line] of cases) {
      it(line, () => {
        expect(text(modbusAscii.build(fields))).toBe(line + '\r\n');
        const p = modbusAscii.parse(frame(line));
        expect(p.valid, p.reason).toBe(true);
        expect(p.fields).toMatchObject({
          slave: fields.slave,
          fc: fields.fc,
          start: fields.start,
          count: fields.count,
        });
        expect(asciiCheck(frame(line))).toBe(true);
      });
    }

    it('a response and an exception', () => {
      // 11 03 06 AE41 5652 4340: byte sum 0x234 → low byte 0x34 → LRC 0xCC
      const res = asciiParse(frame(':110306AE4156524340CC'), { direction: 'response' });
      expect(res.valid, res.reason).toBe(true);
      expect(res.fields.registers).toEqual([0xae41, 0x5652, 0x4340]);
      // 11 83 02: sum 0x96 → LRC 0x6A
      const exc = asciiParse(frame(':1183026A'), { direction: 'response' });
      expect(exc.kind).toBe('exception');
      expect(exc.fields).toMatchObject({ exceptionCode: 2, exceptionName: 'Illegal Data Address' });
    });
  });

  it('the same fields as RTU for every function code, both ways', () => {
    const cases: Array<Record<string, unknown>> = [
      { slave: 3, fc: 1, start: 5, count: 20 },
      { slave: 3, fc: 2, start: 0, count: 8 },
      { slave: 3, fc: 3, start: 100, count: 10 },
      { slave: 3, fc: 4, start: 0, count: 125 },
      { slave: 3, fc: 5, start: 7, coil: true },
      { slave: 3, fc: 6, start: 7, value: 0xbeef },
      {
        slave: 3,
        fc: 15,
        start: 3,
        coils: [true, false, true, true, false, false, true, true, true],
      },
      { slave: 3, fc: 16, start: 9, values: [1, 2, 3, 65535] },
      { slave: 3, fc: 23, readStart: 4, readCount: 3, writeStart: 8, values: [7, 8] },
      { slave: 3, fc: 0x2b, data: '0E 01 00' },
    ];
    for (const f of cases) {
      const a = modbusAscii.build(f);
      const r = modbusRtu.build(f);
      expect(text(a).startsWith(':') && text(a).endsWith('\r\n')).toBe(true);
      expect(H(asciiToRtu(a)!)).toBe(H(r)); // converts to exactly the RTU frame
      expect(H(rtuToAscii(r))).toBe(H(a));
      const pa = modbusAscii.parse(a, { direction: 'request' });
      const pr = modbusRtu.parse(r, { direction: 'request' });
      expect(pa.valid, pa.reason).toBe(true);
      expect(pa.fields).toEqual(pr.fields);
      expect(pa.summary).toBe(pr.summary);
    }
  });

  it('byte spans are mapped onto the text: ":" slave fc … LRC CR LF', () => {
    const f = modbusAscii.build({ slave: 17, fc: 3, start: 107, count: 3 });
    const p = modbusAscii.parse(f);
    expect(p.spans.map((s) => [s.name, s.start, s.end])).toEqual([
      ['start', 0, 1],
      ['slave', 1, 3],
      ['function', 3, 5],
      ['start', 5, 9],
      ['count', 9, 13],
      ['lrc', 13, 15],
      ['end', 15, 17],
    ]);
    expect(p.spans.find((s) => s.name === 'lrc')!.value).toBe('7E (OK)');
    // contiguous and complete
    let at = 0;
    for (const s of p.spans) {
      expect(s.start).toBe(at);
      at = s.end;
    }
    expect(at).toBe(f.length);
  });

  it('accepts lower-case hex; reports a bad LRC with the expected value', () => {
    expect(modbusAscii.parse(frame(':1103006b00037e')).valid).toBe(true);
    const bad = modbusAscii.parse(frame(':1103006B000380'));
    expect(bad.valid).toBe(false);
    expect(bad.integrityOk).toBe(false);
    expect(bad.reason).toBe('LRC mismatch');
    expect(bad.spans.find((s) => s.name === 'lrc')!.value).toBe('80 (BAD, expected 7E)');
    expect(bad.fields).toMatchObject({ slave: 17, fc: 3, start: 107, count: 3 }); // still decoded
    expect(asciiCheck(frame(':1103006B000380'))).toBe(false);
  });

  it('malformed frames are invalid with a reason, never exceptions', () => {
    const bad: Array<[Uint8Array, RegExp]> = [
      [bytes('1103006B00037E\r\n'), /start with ":"/],
      [bytes(':1103006B00037E'), /end with CR LF/],
      [bytes(':1103006B00037E\n'), /end with CR LF/],
      [frame(':1103006B00037'), /Odd number/],
      [frame(':1103006B0003ZZ'), /Invalid hex digit/],
      [frame(':0103'), /Too short/],
      [new Uint8Array(0), /Too short/],
    ];
    for (const [f, re] of bad) {
      const p = modbusAscii.parse(f);
      expect(p.valid).toBe(false);
      expect(p.reason).toMatch(re);
      expect(asciiCheck(f)).toBe(false);
    }
    expect(decodeAscii(frame(':01ÿ3')).ok).toBe(false);
  });

  it('parse never throws on random bytes', () => {
    let seed = 3;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    for (let i = 0; i < 2000; i++) {
      const n = Math.floor(rnd() * 40);
      const b = Uint8Array.from({ length: n }, () => Math.floor(rnd() * 256));
      if (rnd() < 0.6 && n > 4) {
        b[0] = 0x3a;
        b[n - 2] = 0x0d;
        b[n - 1] = 0x0a;
      }
      const p = modbusAscii.parse(b, {
        direction: (['request', 'response', 'unknown'] as const)[i % 3],
      });
      expect(typeof p.valid).toBe('boolean');
      if (!p.valid) expect(p.reason).toBeTruthy();
      for (const s of p.spans) expect(s.end).toBeLessThanOrEqual(b.length);
    }
  });

  it('expectedResponseLength ends a response at CR LF', () => {
    expect(asciiExpected(new Uint8Array(0))).toBeNull();
    expect(asciiExpected(bytes(':11'))).toBeNull();
    expect(asciiExpected(bytes(':1183026A\r'))).toBeNull();
    expect(asciiExpected(bytes(':1183026A\r\n'))).toBe(11);
    expect(asciiExpected(bytes(':1183026A\r\n:extra'))).toBe(11);
  });

  it('shares the schema and pairing with RTU, and expects no answer to a broadcast', () => {
    expect(modbusAscii.fieldsSchema).toBe(modbusRtu.fieldsSchema);
    const req = modbusAscii.parse(modbusAscii.build({ slave: 5, fc: 3, start: 0, count: 1 }));
    const res = modbusAscii.parse(frame(':0503020001F5'), { direction: 'response', request: req });
    expect(modbusAscii.pair!(req, res)).toBe(true);
    expect(
      modbusAscii.expectsResponse!(
        modbusAscii.parse(modbusAscii.build({ slave: 0, fc: 6, start: 0, value: 1 })),
      ),
    ).toBe(false);
    expect(asText(bytes(':AB\r\n'))).toBe(':AB\\r\\n');
    expect(H(aduToAscii(hex('01 03 00 00 00 01')))).toBe(H(frame(':010300000001FB')));
    expect(ASCII_DELIMITERS.end).toEqual(Uint8Array.of(13, 10));
  });

  describe('end to end against the demo ASCII slave', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    async function setup(chunkSize: number | null = null) {
      const t = new MockTransport({
        mode: 'modbus-ascii',
        latencyMs: 3,
        chunkSize,
        now: () => Date.now(),
      });
      await t.open({ ...DEFAULT_BUS });
      return {
        t,
        io: {
          send: (b: Uint8Array) => t.write(b),
          onRx: (cb: Parameters<MockTransport['onData']>[0]) => t.onData(cb),
        },
      };
    }
    const run = async <T>(p: Promise<T>): Promise<T> => {
      let done = false;
      void p.finally(() => (done = true));
      for (let i = 0; i < 3000 && !done; i++) await vi.advanceTimersByTimeAsync(10);
      return p;
    };
    const ex = (io: Awaited<ReturnType<typeof setup>>['io'], f: Record<string, unknown>, o = {}) =>
      performExchange(io, modbusAscii, modbusAscii.build(f), {
        timeoutMs: 200,
        retries: 0,
        now: () => Date.now(),
        ...o,
      });

    it('reads holding registers; the response is decoded with its inherited address', async () => {
      const { io } = await setup();
      const r = await run(ex(io, { slave: 1, fc: 3, start: 10, count: 3 }));
      expect(r.status).toBe('ok');
      expect(r.parsed!.fields).toMatchObject({
        registers: [10, 11, 12],
        startAddress: 10,
        table: 'holding',
      });
      expect(text(r.response!)).toMatch(/^:010306000A000B000C[0-9A-F]{2}\r\n$/);
    });

    it('works when the response arrives one character at a time', async () => {
      const { io } = await setup(1);
      const r = await run(ex(io, { slave: 1, fc: 4, start: 0, count: 2 }));
      expect(r.status).toBe('ok');
      expect(r.parsed!.fields.registers).toHaveLength(2);
    });

    it('exception, write, timeout for another slave, and broadcast', async () => {
      const { io, t } = await setup();
      expect(
        (await run(ex(io, { slave: 1, fc: 3, start: 65535, count: 2, allowOutOfSpec: true })))
          .status,
      ).toBe('exception');
      const w = await run(ex(io, { slave: 1, fc: 16, start: 20, values: [111, 500] }));
      expect(w.status).toBe('ok');
      expect([t.slave.holding[20], t.slave.holding[21]]).toEqual([111, 500]);
      expect(
        (await run(ex(io, { slave: 9, fc: 3, start: 0, count: 1 }, { retries: 1 }))).status,
      ).toBe('timeout');
      const b = await run(ex(io, { slave: 0, fc: 6, start: 3, value: 77 }));
      expect(b.status).toBe('broadcast');
      expect(t.slave.holding[3]).toBe(77);
    });

    it('a request split across writes is still answered; a bad LRC gets no answer', async () => {
      const { t } = await setup();
      const rx: string[] = [];
      t.onData((c) => rx.push(text(c.bytes)));
      const req = modbusAscii.build({ slave: 1, fc: 3, start: 0, count: 1 });
      await t.write(req.slice(0, 5));
      await t.write(req.slice(5));
      await vi.advanceTimersByTimeAsync(20);
      expect(rx.join('')).toMatch(/^:010302[0-9A-F]{4}[0-9A-F]{2}\r\n$/);
      rx.length = 0;
      const bad = req.slice();
      bad[bad.length - 3] = bad[bad.length - 3] === 0x30 ? 0x31 : 0x30;
      await t.write(bad);
      await vi.advanceTimersByTimeAsync(50);
      expect(rx).toEqual([]);
    });
  });
});

describe('Pelco-D', () => {
  const D = (f: Record<string, unknown>) => H(buildD(f));
  describe('published example frames', () => {
    const cases: Array<[string, Record<string, unknown>, string]> = [
      ['stop', { address: 1, action: 0 }, 'FF 01 00 00 00 00 01'],
      ['pan right, speed 0x20', { address: 1, action: 1, panSpeed: 0x20 }, 'FF 01 00 02 20 00 23'],
      [
        'pan left, speed 0x3F, camera 2',
        { address: 2, action: 2, panSpeed: 0x3f },
        'FF 02 00 04 3F 00 45',
      ],
      ['tilt up, speed 0x20', { address: 1, action: 3, tiltSpeed: 0x20 }, 'FF 01 00 08 00 20 29'],
      [
        'up + right',
        { address: 1, action: 5, panSpeed: 0x10, tiltSpeed: 0x08 },
        'FF 01 00 0A 10 08 23',
      ],
      ['zoom tele', { address: 1, action: 9 }, 'FF 01 00 20 00 00 21'],
      ['focus near', { address: 1, action: 11 }, 'FF 01 01 00 00 00 02'],
      ['iris open', { address: 1, action: 13 }, 'FF 01 02 00 00 00 03'],
      ['set preset 1', { address: 1, action: 15, preset: 1 }, 'FF 01 00 03 00 01 05'],
      ['call preset 1', { address: 1, action: 16, preset: 1 }, 'FF 01 00 07 00 01 09'],
      [
        'raw bytes',
        { address: 1, action: 18, cmd1: 0x12, cmd2: 0x34, data1: 0x56, data2: 0x78 },
        'FF 01 12 34 56 78 15',
      ],
    ];
    for (const [name, fields, expected] of cases) {
      it(name, () => {
        expect(D(fields)).toBe(expected);
        const p = parseD(hex(expected));
        expect(p.valid, p.reason).toBe(true);
        expect(p.fields).toMatchObject({ address: fields.address });
        expect(checkD(hex(expected))).toBe(true);
      });
    }
  });

  it('parse describes the command and exposes the fields the builder uses', () => {
    const p = parseD(hex('FF 01 00 0A 10 08 23'));
    expect(p.summary).toBe('Pelco-D Up + right, pan speed 16, tilt speed 8 (address 1)');
    expect(p.fields).toMatchObject({ action: 5, panSpeed: 16, tiltSpeed: 8 });
    expect(parseD(hex('FF 01 00 07 00 09 11')).fields).toMatchObject({ action: 16, preset: 9 });
    expect(parseD(hex('FF 01 12 34 56 78 15')).fields).toMatchObject({ action: 18 });
    expect(p.spans.map((s) => s.name)).toEqual([
      'sync',
      'address',
      'command1',
      'command2',
      'data1',
      'data2',
      'checksum',
    ]);
    expect(p.spans.map((s) => s.start)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it('flags a wrong sync byte, checksum and length', () => {
    const sum = parseD(hex('FF 01 00 02 20 00 24'));
    expect(sum.valid).toBe(false);
    expect(sum.integrityOk).toBe(false);
    expect(sum.reason).toBe('checksum mismatch');
    expect(sum.spans.at(-1)!.value).toBe('24 (BAD, expected 23)');
    expect(parseD(hex('FE 01 00 02 20 00 23')).reason).toMatch(/first byte must be FF/);
    expect(parseD(hex('FF 01 00')).reason).toMatch(/must be 7 bytes, got 3/);
    expect(parseD(new Uint8Array(0)).reason).toMatch(/must be 7 bytes/);
    expect(checkD(hex('FF 01 00 02 20 00 24'))).toBe(false);
    expect(checkD(hex('FE 01 00 02 20 00 23'))).toBe(false);
  });

  it('rejects out-of-range fields with the field name', () => {
    const field = (f: Record<string, unknown>) => {
      try {
        buildD(f);
      } catch (e) {
        return e instanceof FieldError ? e.field : 'other';
      }
      return null;
    };
    expect(field({ address: 256, action: 0 })).toBe('address');
    expect(field({ address: 1, action: 99 })).toBe('action');
    expect(field({ address: 1, action: 1 })).toBe('panSpeed'); // missing
    expect(field({ address: 1, action: 1, panSpeed: 300 })).toBe('panSpeed');
    expect(field({ address: 1, action: 3, tiltSpeed: 64 })).toBe('tiltSpeed');
    expect(field({ address: 1, action: 16, preset: 0 })).toBe('preset');
    expect(field({ address: 1, action: 18, cmd1: -1, cmd2: 0, data1: 0, data2: 0 })).toBe('cmd1');
  });

  it('is one-way and its form is generated from the schema', () => {
    expect(pelcoD.expectsResponse!(parseD(hex('FF 01 00 00 00 00 01')))).toBe(false);
    const schema = pelcoD.fieldsSchema;
    const vis = (a: string) => coerceFields(schema, { ...defaultRaw(schema), action: a }).visible;
    expect(vis('0')).toEqual(['address', 'action']);
    expect(vis('1')).toEqual(['address', 'action', 'panSpeed']);
    expect(vis('3')).toEqual(['address', 'action', 'tiltSpeed']);
    expect(vis('5')).toEqual(['address', 'action', 'panSpeed', 'tiltSpeed']);
    expect(vis('16')).toEqual(['address', 'action', 'preset']);
    expect(vis('18')).toEqual(['address', 'action', 'cmd1', 'cmd2', 'data1', 'data2']);
    // form defaults give a valid frame
    const { fields, errors } = coerceFields(schema, defaultRaw(schema));
    expect(errors).toEqual({});
    expect(pelcoD.build(fields)).toEqual(hex('FF 01 00 00 00 00 01'));
  });

  it('every action round-trips through build and parse', () => {
    for (const a of ACTIONS) {
      const f = { address: 7, action: a.value, panSpeed: 12, tiltSpeed: 9, preset: 5 };
      const p = parseD(buildD(f));
      expect(p.valid, a.label).toBe(true);
      expect(p.fields.action, a.label).toBe(a.value);
    }
    expect(describeCommand(0, 0, 0, 0).text).toBe('Stop');
  });

  it('parse never throws', () => {
    for (let i = 0; i < 1000; i++) {
      const b = Uint8Array.from({ length: i % 12 }, (_, k) => (i * 31 + k * 17) & 0xff);
      const p = parseD(b);
      if (!p.valid) expect(p.reason).toBeTruthy();
      parseP(b);
    }
  });
});

describe('Pelco-P', () => {
  const P = (f: Record<string, unknown>) => H(buildP(f));
  const cases: Array<[string, Record<string, unknown>, string]> = [
    ['stop', { address: 0, action: 0 }, 'A0 00 00 00 00 00 AF 0F'],
    ['pan right, speed 0x20', { address: 0, action: 1, panSpeed: 0x20 }, 'A0 00 00 02 20 00 AF 2D'],
    ['tilt up, speed 0x20', { address: 0, action: 3, tiltSpeed: 0x20 }, 'A0 00 00 08 00 20 AF 27'],
    ['zoom tele', { address: 0, action: 9 }, 'A0 00 00 20 00 00 AF 2F'],
    ['call preset 1', { address: 0, action: 16, preset: 1 }, 'A0 00 00 07 00 01 AF 09'],
    ['camera 5', { address: 4, action: 0 }, 'A0 04 00 00 00 00 AF 0B'],
  ];
  for (const [name, fields, expected] of cases) {
    it(`${name}: ${expected}`, () => {
      expect(P(fields)).toBe(expected); // XOR of every byte from STX to ETX
      const p = parseP(hex(expected));
      expect(p.valid, p.reason).toBe(true);
      expect(checkP(hex(expected))).toBe(true);
    });
  }

  it('flags a bad STX, ETX, checksum and length', () => {
    expect(parseP(hex('A0 00 00 02 20 00 AF 2E')).reason).toBe('checksum mismatch');
    expect(parseP(hex('A1 00 00 02 20 00 AF 2C')).reason).toMatch(/start with A0/);
    expect(parseP(hex('A0 00 00 02 20 00 AE 2C')).reason).toMatch(/AF as byte 7/);
    expect(parseP(hex('A0 00 00 00')).reason).toMatch(/must be 8 bytes, got 4/);
    expect(checkP(hex('A0 00 00 02 20 00 AF 2E'))).toBe(false);
    const p = parseP(hex('A0 00 00 02 20 00 AF 2D'));
    expect(p.spans.map((s) => s.name)).toEqual([
      'stx',
      'address',
      'command1',
      'command2',
      'data1',
      'data2',
      'etx',
      'checksum',
    ]);
    expect(p.summary).toBe('Pelco-P Pan right, pan speed 32 (address 0)');
  });

  it('address is limited to 0–31; the plugin is one-way', () => {
    expect(() => buildP({ address: 32, action: 0 })).toThrow(/Camera address/);
    expect(pelcoP.expectsResponse!(parseP(hex('A0 00 00 00 00 00 AF 0F')))).toBe(false);
    expect(pelcoP.framing).toBe('fixed');
  });
});
