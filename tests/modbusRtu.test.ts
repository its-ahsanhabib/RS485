import { describe, expect, it } from 'vitest';
import {
  EXCEPTION_NAMES,
  build,
  exceptionName,
  expectedResponseLength,
  functionName,
  gapThresholdMs,
  modbusRtu,
  pair,
  parse,
} from '../src/protocols/modbusRtu';
import { FieldError } from '../src/protocols/types';
import { DEFAULT_BUS } from '../src/transport/types';
import { coerceFields, defaultRaw } from '../src/protocols/schemaForm';
import { formatHex, parseHex } from '../src/util/hex';
import { appendChecksum } from '../src/crc';

const hex = (s: string) => parseHex(s).bytes;
const withCrc = (s: string) => appendChecksum(hex(s), 'crc16-modbus');
const built = (f: Record<string, unknown>) => formatHex(build(f));

describe('build: published example frames (Modbus Application Protocol / well-known guides)', () => {
  it('FC01 read coils', () => {
    expect(built({ slave: 17, fc: 1, start: 19, count: 37 })).toBe('11 01 00 13 00 25 0E 84');
  });
  it('FC02 read discrete inputs', () => {
    expect(built({ slave: 17, fc: 2, start: 196, count: 22 })).toBe('11 02 00 C4 00 16 BA A9');
  });
  it('FC03 read holding registers', () => {
    expect(built({ slave: 17, fc: 3, start: 107, count: 3 })).toBe('11 03 00 6B 00 03 76 87');
    expect(built({ slave: 1, fc: 3, start: 0, count: 10 })).toBe('01 03 00 00 00 0A C5 CD');
  });
  it('FC04 read input registers', () => {
    expect(built({ slave: 17, fc: 4, start: 8, count: 1 })).toBe('11 04 00 08 00 01 B2 98');
  });
  it('FC05 write single coil', () => {
    expect(built({ slave: 17, fc: 5, start: 172, coil: true })).toBe('11 05 00 AC FF 00 4E 8B');
    expect(built({ slave: 17, fc: 5, start: 172, coil: false })).toBe(
      formatHex(withCrc('11 05 00 AC 00 00')),
    );
  });
  it('FC06 write single register', () => {
    expect(built({ slave: 17, fc: 6, start: 1, value: 3 })).toBe('11 06 00 01 00 03 9A 9B');
  });
  it('FC0F write multiple coils', () => {
    const coils = [true, false, true, true, false, false, true, true, true, false]; // CD 01
    expect(built({ slave: 17, fc: 15, start: 19, coils })).toBe('11 0F 00 13 00 0A 02 CD 01 BF 0B');
  });
  it('FC10 write multiple registers', () => {
    expect(built({ slave: 17, fc: 16, start: 1, values: [10, 258] })).toBe(
      '11 10 00 01 00 02 04 00 0A 01 02 C6 F0',
    );
  });
  it('FC17 read/write multiple registers', () => {
    const f = build({
      slave: 1,
      fc: 23,
      readStart: 3,
      readCount: 6,
      writeStart: 14,
      values: [255, 255, 255],
    });
    expect(formatHex(f)).toBe(
      formatHex(withCrc('01 17 00 03 00 06 00 0E 00 03 06 00 FF 00 FF 00 FF')),
    );
  });
  it('raw / custom function code', () => {
    expect(built({ slave: 1, fc: 0x2b, data: '0E 01 00' })).toBe(
      formatHex(withCrc('01 2B 0E 01 00')),
    );
    expect(built({ slave: 1, fc: 0x41 })).toBe(formatHex(withCrc('01 41')));
  });
});

describe('build: field handling', () => {
  it('accepts coils/values as strings or arrays and negative registers', () => {
    expect(built({ slave: 1, fc: 16, start: 0, values: '-1, 0x10' })).toBe(
      formatHex(withCrc('01 10 00 00 00 02 04 FF FF 00 10')),
    );
    expect(built({ slave: 1, fc: 15, start: 0, coils: '1 0 1' })).toBe(
      formatHex(withCrc('01 0F 00 00 00 03 01 05')),
    );
  });

  it('packs coils LSB first across byte boundaries', () => {
    const coils = [...Array(9)].map((_, i) => i === 8);
    expect(built({ slave: 1, fc: 15, start: 0, coils })).toBe(
      formatHex(withCrc('01 0F 00 00 00 09 02 00 01')),
    );
  });

  it('reports the offending field', () => {
    const field = (f: Record<string, unknown>) => {
      try {
        build(f);
      } catch (e) {
        expect(e).toBeInstanceOf(FieldError);
        return (e as FieldError).field;
      }
      return null;
    };
    expect(field({ slave: 300, fc: 3, start: 0, count: 1 })).toBe('slave');
    expect(field({ slave: 1, fc: 3, start: 0, count: 126 })).toBe('count');
    expect(field({ slave: 1, fc: 3, start: 0, count: 0 })).toBe('count');
    expect(field({ slave: 1, fc: 1, start: 0, count: 2001 })).toBe('count');
    expect(field({ slave: 1, fc: 3, start: 65535, count: 2 })).toBe('count');
    expect(field({ slave: 1, fc: 3, start: 70000, count: 1 })).toBe('start');
    expect(field({ slave: 1, fc: 6, start: 0, value: 70000 })).toBe('value');
    expect(field({ slave: 1, fc: 16, start: 0, values: [] })).toBe('values');
    expect(field({ slave: 1, fc: 16, start: 0, values: new Array(124).fill(1) })).toBe('values');
    expect(field({ slave: 1, fc: 16, start: 0, values: 'x' })).toBe('values');
    expect(field({ slave: 1, fc: 15, start: 0, coils: '102' })).toBe('coils');
    expect(field({ slave: 1, fc: 5, start: 0 })).toBe('coil');
    expect(field({ slave: 1, fc: 0x41, data: 'zz' })).toBe('data');
    expect(field({ slave: 1, fc: 200, data: '' })).toBe('fc');
    expect(field({ fc: 3, start: 0, count: 1 })).toBe('slave');
  });

  it('"allow out-of-spec" permits limits a device may reject', () => {
    expect(built({ slave: 1, fc: 3, start: 0, count: 200, allowOutOfSpec: true })).toBe(
      formatHex(withCrc('01 03 00 00 00 C8')),
    );
    expect(built({ slave: 255, fc: 200, data: '', allowOutOfSpec: true })).toBe(
      formatHex(withCrc('FF C8')),
    );
    expect(built({ slave: 1, fc: 3, start: 0, count: 0, allowOutOfSpec: true })).toBe(
      formatHex(withCrc('01 03 00 00 00 00')),
    );
  });

  it('broadcast slave 0 is allowed', () => {
    expect(built({ slave: 0, fc: 6, start: 0, value: 1 })).toBe(
      formatHex(withCrc('00 06 00 00 00 01')),
    );
  });
});

describe('form → build → parse round trip for every function code', () => {
  const cases: Array<[string, Record<string, string | boolean>]> = [
    ['01', { fc: '1', start: '5', count: '20' }],
    ['02', { fc: '2', start: '0x10', count: '8' }],
    ['03', { fc: '3', start: '100', count: '10' }],
    ['04', { fc: '4', start: '0', count: '125' }],
    ['05', { fc: '5', start: '7', coil: true }],
    ['06', { fc: '6', start: '7', value: '0xBEEF' }],
    ['15', { fc: '15', start: '3', coils: '1 1 0 1 0 0 0 1 1' }],
    ['16', { fc: '16', start: '9', values: '1, 2, 3, 0xFFFF' }],
    ['23', { fc: '23', readStart: '4', readCount: '3', writeStart: '8', values: '7 8' }],
    ['custom', { fc: '0x2B', data: '0E 01 00' }],
  ];
  for (const [name, patch] of cases) {
    it(`FC ${name}`, () => {
      const schema = modbusRtu.fieldsSchema;
      const { fields, errors } = coerceFields(schema, {
        ...defaultRaw(schema),
        slave: '17',
        ...patch,
      });
      expect(errors).toEqual({});
      const frame = build(fields);
      const p = parse(frame, { direction: 'request' });
      expect(p.valid, p.reason).toBe(true);
      expect(p.kind).toBe('request');
      // every field the form produced (except the lenient flag) is read back identically
      for (const [k, v] of Object.entries(fields)) {
        if (k === 'allowOutOfSpec') continue;
        expect(p.fields[k], k).toEqual(v);
      }
    });
  }
});

describe('parse: requests', () => {
  it('spans cover every byte exactly once and name the fields', () => {
    const p = parse(hex('11 10 00 01 00 02 04 00 0A 01 02 C6 F0'));
    expect(p.valid).toBe(true);
    expect(p.spans.map((s) => s.name)).toEqual([
      'slave',
      'function',
      'start',
      'count',
      'byteCount',
      'data',
      'crc',
    ]);
    const covered = new Array(13).fill(0);
    for (const s of p.spans) for (let i = s.start; i < s.end; i++) covered[i]++;
    expect(covered.every((c) => c === 1)).toBe(true);
    expect(p.fields).toMatchObject({ slave: 17, fc: 16, start: 1, count: 2, values: [10, 258] });
    expect(p.summary).toMatch(/Write Multiple Registers: start 1, count 2/);
  });

  it('marks a bad CRC invalid but still decodes the fields', () => {
    const p = parse(hex('01 03 00 00 00 0A C5 CE'));
    expect(p.valid).toBe(false);
    expect(p.integrityOk).toBe(false);
    expect(p.reason).toMatch(/CRC/);
    expect(p.fields).toMatchObject({ slave: 1, fc: 3, start: 0, count: 10 });
    expect(p.spans.find((s) => s.name === 'crc')!.value).toMatch(/BAD, expected C5 CD/);
  });

  it('flags length and byte-count inconsistencies', () => {
    expect(parse(withCrc('01 03 00 00 00')).reason).toMatch(/must be 8 bytes/);
    expect(parse(withCrc('01 10 00 00 00 02 03 00 01 02')).reason).toMatch(/Byte count 3/);
    expect(parse(withCrc('01 10 00 00 00 02 04 00 01')).reason).toMatch(/Length does not match/);
    expect(parse(withCrc('01 05 00 00 12 34')).reason).toMatch(/FF00/);
    expect(parse(withCrc('01 17 00 00 00 01 00 00 00 02 04 00 01')).valid).toBe(false);
  });

  it('too-short and empty frames are invalid, not exceptions', () => {
    for (const s of ['', '01', '01 03', '01 03 00']) {
      const p = parse(hex(s));
      expect(p.valid).toBe(false);
      expect(p.reason).toMatch(/too short/);
    }
  });

  it('describes broadcast', () => {
    expect(parse(withCrc('00 06 00 00 00 01')).spans[0]!.value).toMatch(/broadcast/);
  });
});

describe('parse: responses', () => {
  const req = (s: string) => parse(withCrc(s), { direction: 'request' });
  const res = (s: string, r?: ReturnType<typeof req>) =>
    parse(withCrc(s), { direction: 'response', request: r });

  it('FC03 registers inherit the start address from the request', () => {
    const p = res('01 03 04 00 0A 01 02', req('01 03 00 6B 00 02'));
    expect(p.valid).toBe(true);
    expect(p.kind).toBe('response');
    expect(p.fields).toMatchObject({
      registers: [10, 258],
      byteCount: 4,
      startAddress: 107,
      table: 'holding',
    });
  });

  it('FC04 → input table, FC01/02 → bits with the requested count', () => {
    expect(res('01 04 02 00 01', req('01 04 00 00 00 01')).fields.table).toBe('input');
    const c = res('01 01 02 CD 01', req('01 01 00 13 00 0A'));
    expect(c.fields.bits).toEqual([true, false, true, true, false, false, true, true, true, false]);
    expect(c.fields).toMatchObject({ startAddress: 19, table: 'coils' });
    expect(res('01 02 01 05', req('01 02 00 00 00 03')).fields.table).toBe('discrete');
    expect((res('01 01 01 05').fields.bits as boolean[]).length).toBe(8); // no request: all bits
  });

  it('FC23 uses readStart', () => {
    const r = req('01 17 00 03 00 01 00 00 00 01 02 00 05');
    expect(res('01 17 02 12 34', r).fields).toMatchObject({ startAddress: 3, registers: [0x1234] });
  });

  it('FC05/06/0F/10 echoes', () => {
    expect(res('11 05 00 AC FF 00').fields).toMatchObject({ start: 172, value: 0xff00 });
    expect(res('11 06 00 01 00 03').fields).toMatchObject({ start: 1, value: 3 });
    expect(res('11 0F 00 13 00 0A').fields).toMatchObject({ start: 19, count: 10 });
    expect(res('11 10 00 01 00 02').fields).toMatchObject({ start: 1, count: 2 });
  });

  it('does not give a response an address when the request was not a request', () => {
    const wrong = res('01 03 02 00 01', res('01 03 02 00 02'));
    expect(wrong.fields.startAddress).toBeUndefined();
  });

  it('flags odd or mismatching byte counts and a bad CRC', () => {
    expect(res('01 03 03 00 01 00').reason).toMatch(/Odd byte count/);
    expect(res('01 03 04 00 01').reason).toMatch(/Length does not match/);
    expect(parse(hex('01 03 02 00 01 00 00'), { direction: 'response' }).valid).toBe(false);
  });

  describe('exceptions', () => {
    for (const [code, name] of Object.entries(EXCEPTION_NAMES)) {
      it(`code ${Number(code).toString(16).padStart(2, '0')}: ${name}`, () => {
        const p = res(`01 83 ${Number(code).toString(16).padStart(2, '0')}`);
        expect(p.kind).toBe('exception');
        expect(p.valid).toBe(true);
        expect(p.fields).toMatchObject({
          exceptionCode: Number(code),
          exceptionName: name,
          fc: 0x83,
        });
        expect(p.summary).toContain(name);
      });
    }
    it('covers 01–0B with a readable name for the undefined 09', () => {
      for (let c = 1; c <= 0x0b; c++) expect(exceptionName(c)).not.toMatch(/^Unknown/);
      expect(exceptionName(9)).toMatch(/Reserved/);
      expect(exceptionName(0x42)).toMatch(/Unknown exception 0x42/);
    });
    it('exception with bad CRC is flagged', () => {
      expect(parse(hex('01 83 02 00 00'), { direction: 'response' }).valid).toBe(false);
    });
    it('names the function even with the exception bit set', () => {
      expect(functionName(0x83)).toBe('Read Holding Registers');
      expect(functionName(0x7e)).toBe('Function 0x7E');
    });
  });
});

describe('direction heuristic for sniffed frames', () => {
  const kind = (s: string) => parse(withCrc(s), { direction: 'unknown' }).kind;
  it('classifies by length and function', () => {
    expect(kind('01 03 00 00 00 0A')).toBe('request');
    expect(kind('01 03 04 00 01 00 02')).toBe('response');
    expect(kind('01 83 02')).toBe('exception');
    expect(kind('01 10 00 00 00 01 02 00 01')).toBe('request');
    expect(kind('01 10 00 00 00 01')).toBe('response');
    expect(kind('01 17 00 00 00 01 00 00 00 01 02 00 05')).toBe('request');
    expect(kind('01 17 02 00 05')).toBe('response');
  });
});

describe('plugin helpers', () => {
  it('checkIntegrity', () => {
    expect(modbusRtu.checkIntegrity(hex('01 03 00 00 00 0A C5 CD'))).toBe(true);
    expect(modbusRtu.checkIntegrity(hex('01 03 00 00 00 0A C5 CC'))).toBe(false);
    expect(modbusRtu.checkIntegrity(hex('01 03'))).toBe(false);
  });

  it('pair matches slave and function, including exceptions', () => {
    const r = parse(withCrc('01 03 00 00 00 01'));
    const ok = parse(withCrc('01 03 02 00 01'), { direction: 'response' });
    const exc = parse(withCrc('01 83 02'), { direction: 'response' });
    const otherFc = parse(withCrc('01 04 02 00 01'), { direction: 'response' });
    const otherSlave = parse(withCrc('02 03 02 00 01'), { direction: 'response' });
    expect(pair(r, ok)).toBe(true);
    expect(pair(r, exc)).toBe(true);
    expect(pair(r, otherFc)).toBe(false);
    expect(pair(r, otherSlave)).toBe(false);
    expect(pair(parse(hex('01')), ok)).toBe(false);
  });

  it('gap threshold: 3.5 chars, 1.75 ms above 19200, user override wins', () => {
    expect(gapThresholdMs({ ...DEFAULT_BUS })).toBeCloseTo(3.646, 2);
    expect(gapThresholdMs({ ...DEFAULT_BUS, baudRate: 115200 })).toBe(1.75);
    expect(gapThresholdMs({ ...DEFAULT_BUS, baudRate: 115200, interFrameMs: 4 })).toBe(4);
    expect(gapThresholdMs({ ...DEFAULT_BUS, baudRate: 9600, parity: 'even' })).toBeCloseTo(4.01, 2);
  });

  it('expectedResponseLength', () => {
    expect(expectedResponseLength(hex('01'))).toBeNull();
    expect(expectedResponseLength(hex('01 03'))).toBeNull();
    expect(expectedResponseLength(hex('01 03 04'))).toBe(9);
    expect(expectedResponseLength(hex('01 83'))).toBe(5);
    expect(expectedResponseLength(hex('01 06'))).toBe(8);
    expect(expectedResponseLength(hex('01 10'))).toBe(8);
    expect(expectedResponseLength(hex('01 17 04'))).toBe(9);
    expect(expectedResponseLength(hex('01 41'))).toBe('unknown');
  });

  it('exposes a schema with the documented extensions', () => {
    const props = modbusRtu.fieldsSchema.properties;
    expect(Object.keys(props)).toContain('allowOutOfSpec');
    expect(props.fc!['x-options']!.map((o) => o.value)).toEqual([1, 2, 3, 4, 5, 6, 15, 16, 23]);
  });
});

describe('parse never throws', () => {
  it('survives random bytes in every direction', () => {
    let seed = 12345;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    for (let i = 0; i < 3000; i++) {
      const n = Math.floor(rnd() * 40);
      const b = Uint8Array.from({ length: n }, () => Math.floor(rnd() * 256));
      if (n > 1 && rnd() < 0.7)
        b[1] = [1, 2, 3, 4, 5, 6, 15, 16, 23, 0x83, 0x90][Math.floor(rnd() * 11)]!;
      for (const direction of ['request', 'response', 'unknown'] as const) {
        const p = parse(b, { direction });
        expect(typeof p.valid).toBe('boolean');
        expect(typeof p.summary).toBe('string');
        for (const s of p.spans) {
          expect(s.start).toBeLessThan(s.end);
          expect(s.end).toBeLessThanOrEqual(b.length);
        }
        if (!p.valid) expect(p.reason).toBeTruthy();
      }
    }
  });
});
