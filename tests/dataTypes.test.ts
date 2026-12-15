import { describe, expect, it } from 'vitest';
import {
  TYPE_WORDS,
  decodeRegisterBlock,
  decodeValue,
  encodeValue,
  formatValue,
  reorder,
  type DataType,
  type WordOrder,
} from '../src/decode/dataTypes';
import { formatModicon, modiconAddress } from '../src/decode/registerMap';

describe('decodeValue: 16-bit', () => {
  it('u16 / i16', () => {
    expect(decodeValue([0xffff], 'u16')).toBe(65535);
    expect(decodeValue([0xffff], 'i16')).toBe(-1);
    expect(decodeValue([0x8000], 'i16')).toBe(-32768);
    expect(decodeValue([0x1234], 'u16', 'BADC')).toBe(0x3412);
  });
});

describe('decodeValue: 32-bit in every word order', () => {
  // 0x12345678 as it appears on the wire for each order
  const wire: Record<WordOrder, number[]> = {
    ABCD: [0x1234, 0x5678],
    BADC: [0x3412, 0x7856],
    CDAB: [0x5678, 0x1234],
    DCBA: [0x7856, 0x3412],
  };
  for (const order of Object.keys(wire) as WordOrder[]) {
    it(`u32 ${order}`, () => expect(decodeValue(wire[order], 'u32', order)).toBe(0x12345678));
  }

  it('i32 negative', () => {
    expect(decodeValue([0xffff, 0xfffe], 'i32')).toBe(-2);
    expect(decodeValue([0xfffe, 0xffff], 'i32', 'CDAB')).toBe(-2);
  });

  // 123.456f = 0x42F6E979
  const f32: Record<WordOrder, number[]> = {
    ABCD: [0x42f6, 0xe979],
    BADC: [0xf642, 0x79e9],
    CDAB: [0xe979, 0x42f6],
    DCBA: [0x79e9, 0xf642],
  };
  for (const order of Object.keys(f32) as WordOrder[]) {
    it(`f32 ${order}`, () => expect(decodeValue(f32[order], 'f32', order)).toBeCloseTo(123.456, 3));
  }
});

describe('decodeValue: 64-bit in every word order', () => {
  // 1.5 = 0x3FF8000000000000
  const f64: Record<WordOrder, number[]> = {
    ABCD: [0x3ff8, 0, 0, 0],
    BADC: [0xf83f, 0, 0, 0],
    CDAB: [0, 0, 0, 0x3ff8],
    DCBA: [0, 0, 0, 0xf83f],
  };
  for (const order of Object.keys(f64) as WordOrder[]) {
    it(`f64 ${order}`, () => expect(decodeValue(f64[order], 'f64', order)).toBe(1.5));
  }
  it('a value that is asymmetric in every word', () => {
    // 0x0102030405060708 as f64 bit pattern: just check reorder against hand-made vectors
    const b = Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8);
    expect([...reorder(b, 'ABCD')]).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect([...reorder(b, 'BADC')]).toEqual([2, 1, 4, 3, 6, 5, 8, 7]);
    expect([...reorder(b, 'CDAB')]).toEqual([7, 8, 5, 6, 3, 4, 1, 2]);
    expect([...reorder(b, 'DCBA')]).toEqual([8, 7, 6, 5, 4, 3, 2, 1]);
  });
});

describe('encodeValue', () => {
  it('round-trips every type and order', () => {
    const samples: Record<DataType, number[]> = {
      u16: [0, 1, 65535, 0x1234],
      i16: [-32768, -1, 0, 32767],
      u32: [0, 0x12345678, 0xffffffff],
      i32: [-2147483648, -1, 2147483647, 123456],
      f32: [0, 1.5, -123.25, 1e10],
      f64: [0, 1.5, -123.456, 1e300, Math.PI],
    };
    for (const type of Object.keys(samples) as DataType[]) {
      for (const order of ['ABCD', 'BADC', 'CDAB', 'DCBA'] as WordOrder[]) {
        for (const v of samples[type]) {
          const regs = encodeValue(v, type, order);
          expect(regs).toHaveLength(TYPE_WORDS[type]);
          expect(decodeValue(regs, type, order), `${type} ${order} ${v}`).toBe(v);
        }
      }
    }
  });

  it('matches the known wire patterns', () => {
    expect(encodeValue(123.456, 'f32', 'CDAB')).toEqual([0xe979, 0x42f6]);
    expect(encodeValue(0x12345678, 'u32', 'DCBA')).toEqual([0x7856, 0x3412]);
  });

  it('rejects out-of-range integers', () => {
    expect(() => encodeValue(65536, 'u16')).toThrow(RangeError);
    expect(() => encodeValue(-1, 'u32')).toThrow(RangeError);
    expect(() => encodeValue(1.5, 'i16')).toThrow(RangeError);
    expect(() => encodeValue(2 ** 31, 'i32')).toThrow(RangeError);
  });
});

describe('decodeRegisterBlock', () => {
  it('groups registers by type width and flags a trailing partial value', () => {
    const rows = decodeRegisterBlock([0x42f6, 0xe979, 0x0001], 'f32');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ index: 0, words: 2, raw: '42F6 E979' });
    expect(rows[0]!.text).toBe('123.456');
    expect(rows[1]).toMatchObject({ index: 2, value: null, text: 'incomplete', raw: '0001' });
  });
  it('u16 gives one row per register; empty gives none', () => {
    expect(decodeRegisterBlock([1, 0xffff], 'i16').map((r) => r.text)).toEqual(['1', '-1']);
    expect(decodeRegisterBlock([], 'u16')).toEqual([]);
  });
  it('throws a RangeError when decodeValue gets too few registers', () => {
    expect(() => decodeValue([1], 'u32')).toThrow(RangeError);
  });
});

describe('formatValue', () => {
  it('limits float noise and names special values', () => {
    expect(formatValue(Math.fround(0.1), 'f32')).toBe('0.1');
    expect(formatValue(0.1 + 0.2, 'f64')).toBe('0.3');
    expect(formatValue(NaN, 'f32')).toBe('NaN');
    expect(formatValue(-Infinity, 'f64')).toBe('-Infinity');
    expect(formatValue(-5, 'i16')).toBe('-5');
  });
});

describe('Modicon addresses', () => {
  it('maps zero-based to table numbers', () => {
    expect(modiconAddress('holding', 0)).toBe(40001);
    expect(modiconAddress('input', 0)).toBe(30001);
    expect(modiconAddress('discrete', 0)).toBe(10001);
    expect(modiconAddress('coils', 0)).toBe(1);
    expect(modiconAddress('holding', 9998)).toBe(49999);
    expect(modiconAddress('holding', 9999)).toBe(410000);
  });
  it('pads for display', () => {
    expect(formatModicon('coils', 0)).toBe('00001');
    expect(formatModicon('holding', 107)).toBe('40108');
    expect(formatModicon('holding', 9999)).toBe('410000');
  });
});
