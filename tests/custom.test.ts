import { describe, expect, it } from 'vitest';
import {
  CHECKSUM_TYPES,
  checksumLength,
  compileCustomProtocol,
  computeChecksum,
  customTemplate,
  fieldRange,
  schemaOf,
  validateCustomDefinition,
  type CustomProtocolDef,
} from '../src/protocols/custom';
import { coerceFields, defaultRaw, rawFromFields } from '../src/protocols/schemaForm';
import { FieldError } from '../src/protocols/types';
import { formatHex, parseHex } from '../src/util/hex';
import {
  registerProtocol,
  getProtocol,
  unregisterProtocol,
  listProtocols,
} from '../src/protocols/registry';

const H = (b: Uint8Array) => formatHex(b);
const hex = (s: string) => parseHex(s).bytes;
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

describe('checksums (check value for "123456789")', () => {
  const v = new TextEncoder().encode('123456789');
  it('each type, in its byte order', () => {
    expect(H(computeChecksum('sum8', v))).toBe('DD');
    expect(H(computeChecksum('xor8', v))).toBe('31');
    expect(H(computeChecksum('crc8', v))).toBe('F4');
    expect(H(computeChecksum('crc16-modbus', v))).toBe('37 4B'); // 0x4B37, low byte first
    expect(H(computeChecksum('crc16-modbus', v, 'big'))).toBe('4B 37');
    expect(H(computeChecksum('crc16-ccitt', v))).toBe('29 B1'); // 0x29B1, high byte first
    expect(H(computeChecksum('crc16-ccitt', v, 'little'))).toBe('B1 29');
    expect(computeChecksum('none', v)).toHaveLength(0);
    expect(computeChecksum(undefined, v)).toHaveLength(0);
  });
  it('Modbus vector 01 03 00 00 00 0A → C5 CD', () => {
    expect(H(computeChecksum('crc16-modbus', hex('01 03 00 00 00 0A')))).toBe('C5 CD');
  });
  it('lengths', () => {
    expect(CHECKSUM_TYPES.map(checksumLength)).toEqual([0, 1, 1, 2, 2, 1]);
  });
});

describe('the template definition', () => {
  const def = customTemplate();
  const p = compileCustomProtocol(def);

  it('is valid and the frame layout adds up: 2 header + 1 + 1 + 4 + 2 CRC = 10', () => {
    expect(validateCustomDefinition(def)).toEqual([]);
    const f = p.build({ address: 5, command: 2, value: 1.5 });
    expect(f).toHaveLength(10);
    // AA 55 | 05 | 02 | 1.5f little-endian = 00 00 C0 3F | CRC16/Modbus of the first 8 bytes, low byte first
    expect(H(f.subarray(0, 8))).toBe('AA 55 05 02 00 00 C0 3F');
    expect(H(f.subarray(8))).toBe(H(computeChecksum('crc16-modbus', f.subarray(0, 8))));
  });

  it('builds, parses and reads the same fields back; the CRC is checked', () => {
    const f = p.build({ address: 5, command: 2, value: -273.15 });
    const r = p.parse(f);
    expect(r.valid, r.reason).toBe(true);
    expect(r.fields).toMatchObject({ address: 5, command: 2 });
    expect(r.fields.value).toBeCloseTo(-273.15, 3);
    expect(p.checkIntegrity(f)).toBe(true);
    expect(r.spans.map((s) => s.name)).toEqual([
      'header',
      'address',
      'command',
      'value',
      'checksum',
    ]);
    expect(r.spans.find((s) => s.name === 'command')!.value).toBe('2 (Write)'); // option label shown
    const bad = f.slice();
    bad[9] = bad[9]! ^ 0xff;
    const rb = p.parse(bad);
    expect(rb.valid).toBe(false);
    expect(rb.integrityOk).toBe(false);
    expect(rb.reason).toBe('checksum mismatch');
    expect(rb.spans.at(-1)!.value).toMatch(/BAD, expected/);
    expect(p.checkIntegrity(bad)).toBe(false);
  });

  it('the form is generated from the fields, in frame order, with ranges and defaults', () => {
    const s = p.fieldsSchema;
    expect(Object.keys(s.properties)).toEqual(['address', 'command', 'value']);
    expect(s.properties.address).toMatchObject({
      type: 'integer',
      minimum: 1,
      maximum: 247,
      default: 1,
    });
    expect(s.properties.command!['x-options']).toEqual(def.fields[1]!.options);
    expect(s.properties.value).toMatchObject({ type: 'number', default: 0 });
    const { fields, errors } = coerceFields(s, defaultRaw(s));
    expect(errors).toEqual({});
    expect(p.parse(p.build(fields)).valid).toBe(true); // the default form always gives a valid frame
    expect(coerceFields(s, { ...defaultRaw(s), address: '300' }).errors.address).toMatch(
      /between 1 and 247/,
    );
    expect(coerceFields(s, { ...defaultRaw(s), value: 'abc' }).errors.value).toMatch(
      /Enter a number/,
    );
    expect(coerceFields(s, { ...defaultRaw(s), value: '1e3' }).fields.value).toBe(1000);
    expect(rawFromFields(s, { address: 9, command: 2, value: 2.5 })).toMatchObject({
      address: '9',
      command: '2',
      value: '2.5',
    });
  });

  it('reports the offending field when building', () => {
    const field = (f: Record<string, unknown>) => {
      try {
        p.build(f);
      } catch (e) {
        return e instanceof FieldError ? e.field : 'other';
      }
      return null;
    };
    expect(field({ address: 0, command: 1, value: 0 })).toBe('address');
    expect(field({ address: 1, command: 1, value: 'x' })).toBe('value');
    expect(field({ address: 1.5, command: 1, value: 0 })).toBe('address');
    expect(field({ address: 1, command: 1, value: 0 })).toBeNull();
    expect(field({ value: 0 })).toBeNull(); // missing fields fall back to their defaults
  });
});

describe('field types and byte orders', () => {
  const def = (
    fields: CustomProtocolDef['fields'],
    extra: Partial<CustomProtocolDef> = {},
  ): CustomProtocolDef => ({
    id: 'types',
    name: 'Types',
    framing: { type: 'gap' },
    fields,
    ...extra,
  });
  const roundTrip = (fields: CustomProtocolDef['fields'], values: Record<string, unknown>) => {
    const d = def(fields);
    expect(validateCustomDefinition(d)).toEqual([]);
    const p = compileCustomProtocol(d);
    const frame = p.build(values);
    const parsed = p.parse(frame);
    expect(parsed.valid, parsed.reason).toBe(true);
    return { frame, fields: parsed.fields };
  };

  it('unsigned integers, 1–6 bytes, big and little endian, at their limits', () => {
    for (const len of [1, 2, 3, 4, 5, 6]) {
      for (const endian of ['big', 'little'] as const) {
        const max = 2 ** (8 * len) - 1;
        for (const v of [0, 1, 0x12, max, Math.floor(max / 3)]) {
          const r = roundTrip([{ name: 'x', offset: 0, length: len, type: 'uint', endian }], {
            x: v,
          });
          expect(r.fields.x, `uint${len * 8} ${endian} ${v}`).toBe(v);
        }
      }
    }
  });

  it('wire bytes of known values', () => {
    const one = (type: 'uint' | 'int', length: number, endian: 'big' | 'little', v: number) =>
      H(roundTrip([{ name: 'x', offset: 0, length, type, endian }], { x: v }).frame);
    expect(one('uint', 2, 'big', 0x1234)).toBe('12 34');
    expect(one('uint', 2, 'little', 0x1234)).toBe('34 12');
    expect(one('uint', 4, 'big', 0xdeadbeef)).toBe('DE AD BE EF');
    expect(one('uint', 3, 'little', 0x010203)).toBe('03 02 01');
    expect(one('int', 2, 'big', -2)).toBe('FF FE');
    expect(one('int', 1, 'big', -128)).toBe('80');
    expect(one('int', 4, 'little', -1)).toBe('FF FF FF FF');
  });

  it('signed integers read back negative, within range', () => {
    for (const len of [1, 2, 3, 4, 6]) {
      const lo = -(2 ** (8 * len - 1));
      const hi = 2 ** (8 * len - 1) - 1;
      for (const v of [lo, -1, 0, 1, hi]) {
        expect(
          roundTrip([{ name: 'x', offset: 0, length: len, type: 'int' }], { x: v }).fields.x,
        ).toBe(v);
      }
    }
    expect(fieldRange({ type: 'int', length: 1 })).toEqual([-128, 127]);
    expect(fieldRange({ type: 'uint', length: 2 })).toEqual([0, 65535]);
    expect(fieldRange({ type: 'float', length: 4 })).toBeNull();
  });

  it('floats: float32 and float64, both byte orders', () => {
    expect(
      H(roundTrip([{ name: 'f', offset: 0, length: 4, type: 'float' }], { f: 123.456 }).frame),
    ).toBe('42 F6 E9 79');
    expect(
      H(
        roundTrip([{ name: 'f', offset: 0, length: 4, type: 'float', endian: 'little' }], {
          f: 123.456,
        }).frame,
      ),
    ).toBe('79 E9 F6 42');
    expect(
      roundTrip([{ name: 'f', offset: 0, length: 4, type: 'float' }], { f: 123.456 }).fields.f,
    ).toBeCloseTo(123.456, 4);
    expect(
      H(roundTrip([{ name: 'd', offset: 0, length: 8, type: 'float' }], { d: 1.5 }).frame),
    ).toBe('3F F8 00 00 00 00 00 00');
    expect(
      roundTrip([{ name: 'd', offset: 0, length: 8, type: 'float', endian: 'little' }], {
        d: Math.PI,
      }).fields.d,
    ).toBe(Math.PI);
  });

  it('ascii text is padded with NULs and read back trimmed; bytes are hex', () => {
    const r = roundTrip(
      [
        { name: 'tag', offset: 0, length: 6, type: 'ascii' },
        { name: 'blob', offset: 6, length: 3, type: 'bytes' },
      ],
      { tag: 'AB1', blob: 'de ad BE' },
    );
    expect(H(r.frame)).toBe('41 42 31 00 00 00 DE AD BE');
    expect(r.fields).toEqual({ tag: 'AB1', blob: 'DE AD BE' });
  });

  it('rejects values that do not fit', () => {
    const p = compileCustomProtocol(
      def([
        { name: 'u', offset: 0, length: 1, type: 'uint' },
        { name: 't', offset: 1, length: 2, type: 'ascii' },
        { name: 'b', offset: 3, length: 2, type: 'bytes' },
      ]),
    );
    const field = (f: Record<string, unknown>) => {
      try {
        p.build({ u: 0, t: '', b: '00 00', ...f });
      } catch (e) {
        return e instanceof FieldError ? e.field : 'other';
      }
      return null;
    };
    expect(field({ u: 256 })).toBe('u');
    expect(field({ u: -1 })).toBe('u');
    expect(field({ t: 'abc' })).toBe('t');
    expect(field({ t: '€' })).toBe('t');
    expect(field({ b: '00' })).toBe('b');
    expect(field({ b: '00 00 00' })).toBe('b');
    expect(field({ b: 'zz zz' })).toBe('b');
  });

  it('unused bytes between fields are reserved (zero) and shown as such', () => {
    const d = def([
      { name: 'a', offset: 1, length: 1, type: 'uint' },
      { name: 'b', offset: 4, length: 1, type: 'uint' },
    ]);
    const p = compileCustomProtocol(d);
    const f = p.build({ a: 7, b: 9 });
    expect(H(f)).toBe('00 07 00 00 09');
    expect(p.parse(f).spans.map((s) => [s.name, s.start, s.end])).toEqual([
      ['reserved', 0, 1],
      ['a', 1, 2],
      ['reserved', 2, 4],
      ['b', 4, 5],
    ]);
  });
});

describe('framing, header, footer and checksum placement', () => {
  const base = (patch: Partial<CustomProtocolDef>): CustomProtocolDef => ({
    id: 'frm',
    name: 'Frm',
    framing: { type: 'fixed', length: 8 },
    fields: [
      { name: 'cmd', offset: 1, length: 1, type: 'uint' },
      { name: 'val', offset: 2, length: 2, type: 'uint' },
    ],
    ...patch,
  });

  it('header + fields + checksum + footer; the checksum can skip the first bytes', () => {
    const d = base({
      header: '02',
      checksum: { type: 'sum8', from: 1 },
      footer: '03',
      framing: { type: 'fixed', length: 6 },
    });
    expect(validateCustomDefinition(d)).toEqual([]);
    const p = compileCustomProtocol(d);
    const f = p.build({ cmd: 0x10, val: 0x0102 });
    // 02 | 10 | 01 02 | sum8(10 01 02)=0x13 | 03
    expect(H(f)).toBe('02 10 01 02 13 03');
    expect(p.parse(f).valid).toBe(true);
    const flip = f.slice();
    flip[1] = 0x11; // inside the covered range
    expect(p.parse(flip).reason).toBe('checksum mismatch');
    const noCover = f.slice();
    noCover[0] = 0x55; // the header byte is NOT covered, but it must still match
    expect(p.parse(noCover).reason).toMatch(/header should be 02/);
  });

  it('all five checksum types work end to end', () => {
    for (const type of ['sum8', 'xor8', 'crc8', 'crc16-modbus', 'crc16-ccitt'] as const) {
      const n = checksumLength(type);
      const d = base({ framing: { type: 'fixed', length: 4 + n }, checksum: { type } });
      const p = compileCustomProtocol(d);
      const f = p.build({ cmd: 1, val: 0x1234 });
      expect(f).toHaveLength(4 + n);
      expect(H(f.subarray(4))).toBe(H(computeChecksum(type, f.subarray(0, 4))));
      expect(p.parse(f).valid, type).toBe(true);
      const bad = f.slice();
      bad[2] = bad[2]! ^ 1;
      expect(p.parse(bad).valid, type).toBe(false);
    }
  });

  it('wrong length, header or footer are invalid with a reason', () => {
    const p = compileCustomProtocol(
      base({ header: 'AA', footer: '0D 0A', framing: { type: 'fixed', length: 7 } }),
    );
    const good = p.build({ cmd: 1, val: 2 });
    expect(H(good)).toBe('AA 01 00 02 00 0D 0A');
    expect(p.parse(good).valid).toBe(true);
    expect(p.parse(good.subarray(0, 5)).reason).toMatch(/expected 7 bytes, got 5/);
    expect(p.parse(hex('AB 01 00 02 00 0D 0A')).reason).toMatch(/header should be AA/);
    expect(p.parse(hex('AA 01 00 02 00 0D 0B')).reason).toMatch(/footer should be 0D 0A/);
    expect(p.parse(new Uint8Array(0)).valid).toBe(false);
  });

  it('expected response length: fixed → total, delimiter → scans for the footer, gap → unknown', () => {
    const fixed = compileCustomProtocol(base({ framing: { type: 'fixed', length: 8 } }));
    expect(fixed.expectedResponseLength!(hex('01'))).toBe(8);
    const delim = compileCustomProtocol(
      base({ header: '3A', footer: '0D 0A', framing: { type: 'delimiter' } }),
    );
    expect(delim.framing).toBe('delimiter');
    const f = delim.build({ cmd: 1, val: 2 });
    expect(delim.expectedResponseLength!(f.subarray(0, 4))).toBeNull();
    expect(delim.expectedResponseLength!(f)).toBe(f.length);
    expect(delim.expectedResponseLength!(Uint8Array.from([...f, 0x99]))).toBe(f.length);
    expect(
      compileCustomProtocol(base({ framing: { type: 'gap', gapMs: 12 } })).expectedResponseLength!(
        hex('01'),
      ),
    ).toBe('unknown');
    expect(
      compileCustomProtocol(base({ framing: { type: 'gap', gapMs: 12 } })).gapThresholdMs!(
        {} as never,
      ),
    ).toBe(12);
  });

  it('"response": false makes it a one-way protocol', () => {
    expect(compileCustomProtocol(base({ response: false })).expectsResponse!({} as never)).toBe(
      false,
    );
    expect(compileCustomProtocol(base({})).expectsResponse).toBeUndefined();
  });
});

describe('validateCustomDefinition', () => {
  const ok = (): CustomProtocolDef => clone(customTemplate());
  const problems = (mutate: (d: CustomProtocolDef) => void) => {
    const d = ok();
    mutate(d);
    return validateCustomDefinition(d);
  };

  it('the template is fine; garbage input is reported, not thrown', () => {
    expect(validateCustomDefinition(ok())).toEqual([]);
    expect(validateCustomDefinition(null)).toEqual(['The definition must be an object']);
    expect(validateCustomDefinition('x')[0]).toMatch(/object/);
    expect(validateCustomDefinition({})[0]).toMatch(/id must be/);
    expect(validateCustomDefinition({ id: 'ok-id', name: 'n' })).toContain('framing is required');
  });

  it('identity: id format, clash with a built-in, name', () => {
    expect(problems((d) => (d.id = 'My Device'))[0]).toMatch(/id must be/);
    expect(problems((d) => (d.id = 'modbus-rtu'))[0]).toMatch(/built-in/);
    expect(problems((d) => (d.id = 'pelco-d'))[0]).toMatch(/built-in/);
    expect(problems((d) => (d.name = ' '))[0]).toMatch(/name is required/);
  });

  it('fields: names, positions, sizes, overlaps', () => {
    expect(problems((d) => (d.fields[1]!.name = 'address'))).toContain(
      'field 2 "address": duplicate name',
    );
    expect(problems((d) => (d.fields[0]!.name = '1bad'))[0]).toMatch(/name must be letters/);
    expect(problems((d) => (d.fields[2]!.length = 3))[0]).toMatch(/a float is 4 or 8 bytes/);
    expect(problems((d) => (d.fields[0]!.length = 7))[0]).toMatch(/at most 6 bytes/);
    expect(problems((d) => (d.fields[0]!.offset = 1))[0]).toMatch(/overlaps the header/);
    expect(problems((d) => (d.fields[1]!.offset = 2))[0]).toMatch(
      /field "command" overlaps field "address" at byte 2/,
    );
    expect(problems((d) => (d.fields[0]!.offset = -1))[0]).toMatch(/offset must be/);
    expect(problems((d) => ((d.fields[0] as { type: string }).type = 'word'))[0]).toMatch(
      /type must be/,
    );
  });

  it('limits, defaults and options', () => {
    expect(problems((d) => (d.fields[0]!.max = 300))[0]).toMatch(/max 300 is above what 1 byte/);
    expect(problems((d) => (d.fields[0]!.min = 10))[0]).toMatch(/default 1 is outside 10…247/);
    expect(problems((d) => ((d.fields[0]!.min = 9), (d.fields[0]!.max = 3)))[0]).toMatch(
      /min is greater than max/,
    );
    expect(problems((d) => d.fields[1]!.options!.push({ value: 1, label: 'dup' }))).toContain(
      'field 2 "command": option value 1 appears twice',
    );
    expect(problems((d) => (d.fields[1]!.options![0]!.value = 999))[0]).toMatch(
      /does not fit in 1 byte/,
    );
    expect(problems((d) => (d.fields[2]!.options = [{ value: 1, label: 'x' }]))[0]).toMatch(
      /options only apply to uint and int/,
    );
    expect(problems((d) => ((d.fields[0] as { default: unknown }).default = 'x'))[0]).toMatch(
      /default must be a number/,
    );
  });

  it('framing: fixed length, delimiter footer, hex, checksum', () => {
    expect(problems((d) => (d.framing.length = 9))[0]).toMatch(
      /framing.length 9 is too short|needs/i,
    );
    expect(problems((d) => (d.framing.length = 6))[0]).toMatch(/too short.*need 10 bytes/);
    expect(problems((d) => delete d.framing.length)[0]).toMatch(/framing.length .* is required/);
    expect(problems((d) => (d.framing = { type: 'delimiter' }))[0]).toMatch(/needs a footer/);
    expect(problems((d) => ((d.framing = { type: 'delimiter' }), (d.footer = '0D 0A')))).toEqual(
      [],
    );
    expect(problems((d) => (d.header = 'AA GG'))[0]).toMatch(/header is not valid hex/);
    expect(problems((d) => (d.footer = '1'))).toEqual([
      'framing.length 10 is too short: the header and fields need 11 bytes with the checksum and footer',
    ]);
    expect(problems((d) => ((d.checksum as { type: string }).type = 'md5'))[0]).toMatch(
      /checksum.type must be one of/,
    );
    expect(problems((d) => (d.checksum!.from = 99))[0]).toMatch(
      /checksum.from must be between 0 and 8/,
    );
    expect(
      problems((d) => ((d.framing = { type: 'gap' }), (d.fields[2]!.offset = 2000)))[0],
    ).toMatch(/maximum 1024/);
  });
});

describe('robustness', () => {
  it('parse never throws on random bytes, and spans always stay inside the frame', () => {
    const p = compileCustomProtocol(customTemplate());
    let seed = 11;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    for (let i = 0; i < 3000; i++) {
      const n = Math.floor(rnd() * 20);
      const b = Uint8Array.from({ length: n }, () => Math.floor(rnd() * 256));
      if (n >= 2 && rnd() < 0.5) {
        b[0] = 0xaa;
        b[1] = 0x55;
      }
      const r = p.parse(b, { direction: (['request', 'response', 'unknown'] as const)[i % 3] });
      expect(typeof r.valid).toBe('boolean');
      if (!r.valid) expect(r.reason).toBeTruthy();
      for (const s of r.spans) {
        expect(s.start).toBeLessThan(s.end);
        expect(s.end).toBeLessThanOrEqual(n);
      }
    }
  });

  it('a valid frame has contiguous spans covering every byte', () => {
    const p = compileCustomProtocol({
      ...customTemplate(),
      footer: '0D',
      framing: { type: 'fixed', length: 11 },
    });
    const f = p.build({ address: 1, command: 1, value: 3 });
    let at = 0;
    for (const s of p.parse(f).spans) {
      expect(s.start).toBe(at);
      at = s.end;
    }
    expect(at).toBe(f.length);
  });

  it('plugs into the registry like a built-in and can be removed again', () => {
    const p = compileCustomProtocol(customTemplate());
    registerProtocol(p);
    expect(getProtocol('my-device')).toBe(p);
    expect(listProtocols().map((x) => x.id)).toEqual(
      expect.arrayContaining(['modbus-rtu', 'modbus-ascii', 'pelco-d', 'pelco-p', 'my-device']),
    );
    unregisterProtocol('my-device');
    expect(getProtocol('my-device')).toBeUndefined();
    expect(schemaOf(customTemplate()).type).toBe('object');
  });
});
