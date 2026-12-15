import { describe, expect, it } from 'vitest';
import { decodeEntry, entryWords, layoutRows, validateEntry } from '../src/decode/registerMap';
import { encodeValue, type WordOrder } from '../src/decode/dataTypes';
import { parseCsv } from '../src/store/csv';
import { parseRegisterMapCsv, registerMapToCsv } from '../src/store/registerMapCsv';
import type { RegisterMap, RegisterMapEntry } from '../src/store/types';

const E = (patch: Partial<RegisterMapEntry>): RegisterMapEntry => ({
  slave: 1,
  table: 'holding',
  reg: 0,
  name: 'x',
  type: 'u16',
  ...patch,
});

describe('decodeEntry', () => {
  it('integers with scale and offset', () => {
    expect(decodeEntry(E({}), [1234])).toEqual({ text: '1234', value: 1234 });
    expect(decodeEntry(E({ type: 'i16' }), [0xfffe])).toEqual({ text: '-2', value: -2 });
    expect(decodeEntry(E({ scale: 0.1 }), [123])).toEqual({ text: '12.3', value: 123 * 0.1 });
    expect(decodeEntry(E({ scale: 0.5, offset: -40 }), [100])).toEqual({ text: '10', value: 10 });
    expect(decodeEntry(E({ type: 'u32', scale: 0.001 }), [0x0001, 0x86a0]).text).toBe('100'); // 100000 * 0.001
  });

  it('every word order for f32 and u32', () => {
    for (const order of ['ABCD', 'BADC', 'CDAB', 'DCBA'] as WordOrder[]) {
      const f = encodeValue(230.5, 'f32', order);
      expect(decodeEntry(E({ type: 'f32', wordOrder: order }), f)).toEqual({
        text: '230.5',
        value: 230.5,
      });
      const u = encodeValue(0x12345678, 'u32', order);
      expect(decodeEntry(E({ type: 'u32', wordOrder: order }), u).value).toBe(0x12345678);
    }
  });

  it('f64 and default word order ABCD', () => {
    expect(decodeEntry(E({ type: 'f64' }), encodeValue(Math.PI, 'f64')).value).toBe(Math.PI);
    expect(decodeEntry(E({ type: 'f32' }), [0x42f6, 0xe979]).text).toBe('123.456');
  });

  it('bitfield lists set bits', () => {
    expect(decodeEntry(E({ type: 'bitfield' }), [0x00a5])).toEqual({
      text: '0x00A5 (bits 0, 2, 5, 7)',
      value: 0xa5,
    });
    expect(decodeEntry(E({ type: 'bitfield' }), [0]).text).toBe('0x0000 (none)');
    expect(decodeEntry(E({ type: 'bitfield' }), [0x8000]).text).toBe('0x8000 (bits 15)');
  });

  it('ascii: two characters per register, trailing NUL/space trimmed', () => {
    const regs = [0x4142, 0x4300, 0x0000]; // "ABC\0\0\0"
    expect(decodeEntry(E({ type: 'ascii', length: 3 }), regs)).toEqual({
      text: 'ABC',
      value: null,
    });
    expect(decodeEntry(E({ type: 'ascii', length: 2 }), [0x4869, 0x2020]).text).toBe('Hi');
    expect(decodeEntry(E({ type: 'ascii', length: 1 }), [0x4101]).text).toBe('A.'); // non-printable shown as .
    expect(decodeEntry(E({ type: 'ascii' }), [0x4142]).text).toBe('AB'); // length defaults to 1
  });

  it('coil and discrete tables decode 0/1 regardless of type', () => {
    expect(decodeEntry(E({ table: 'coils' }), [1])).toEqual({ text: 'ON', value: 1 });
    expect(decodeEntry(E({ table: 'discrete', type: 'f64' }), [0])).toEqual({
      text: 'OFF',
      value: 0,
    });
  });

  it('a short input is "incomplete", never an exception', () => {
    expect(decodeEntry(E({ type: 'u32' }), [1]).text).toBe('incomplete');
    expect(decodeEntry(E({ type: 'ascii', length: 4 }), [1, 2]).text).toBe('incomplete');
  });

  it('non-finite results are named', () => {
    expect(decodeEntry(E({ type: 'f32' }), [0x7fc0, 0x0000]).text).toBe('NaN');
    expect(decodeEntry(E({ type: 'f32', scale: 2 }), [0x7f80, 0x0000]).text).toBe('Infinity');
  });
});

describe('entryWords', () => {
  it('counts registers per type', () => {
    expect(entryWords(E({ type: 'u16' }))).toBe(1);
    expect(entryWords(E({ type: 'f32' }))).toBe(2);
    expect(entryWords(E({ type: 'f64' }))).toBe(4);
    expect(entryWords(E({ type: 'ascii', length: 8 }))).toBe(8);
    expect(entryWords(E({ type: 'bitfield' }))).toBe(1);
    expect(entryWords(E({ table: 'coils', type: 'f64' }))).toBe(1);
  });
});

describe('validateEntry', () => {
  it('accepts a good entry', () => expect(validateEntry(E({}))).toEqual([]));
  it('names each problem', () => {
    expect(validateEntry(E({ slave: 300 }))[0]).toMatch(/slave/);
    expect(validateEntry(E({ reg: -1 }))[0]).toMatch(/register/);
    expect(validateEntry(E({ type: 'float' as never }))[0]).toMatch(/type must be one of/);
    expect(validateEntry(E({ table: 'ram' as never }))[0]).toMatch(/table/);
    expect(validateEntry(E({ wordOrder: 'XXXX' as never }))[0]).toMatch(/word order/);
    expect(validateEntry(E({ scale: NaN }))[0]).toMatch(/scale/);
    expect(validateEntry(E({ type: 'ascii', length: 200 }))[0]).toMatch(/length/);
    expect(validateEntry(E({ type: 'f64', reg: 65534 }))[0]).toMatch(/runs past/);
  });
});

describe('layoutRows', () => {
  const names = (rows: ReturnType<typeof layoutRows>) =>
    rows.map((r) => `${r.offset}:${r.words}:${r.entry?.name ?? '-'}`);

  it('plain registers when there is no map', () => {
    expect(names(layoutRows(10, 3, [], 1, 'holding'))).toEqual(['0:1:-', '1:1:-', '2:1:-']);
  });

  it('multi-register entries claim their registers', () => {
    const entries = [
      E({ reg: 11, name: 'F', type: 'f32' }),
      E({ reg: 10, name: 'A' }),
      E({ reg: 13, name: 'S', type: 'ascii', length: 2 }),
    ];
    expect(names(layoutRows(10, 6, entries, 1, 'holding'))).toEqual([
      '0:1:A',
      '1:2:F',
      '3:2:S',
      '5:1:-',
    ]);
  });

  it('ignores other slaves/tables and entries outside the range', () => {
    const entries = [
      E({ reg: 10, slave: 2, name: 'other-slave' }),
      E({ reg: 10, table: 'input', name: 'other-table' }),
      E({ reg: 99, name: 'far' }),
    ];
    expect(names(layoutRows(10, 2, entries, 1, 'holding'))).toEqual(['0:1:-', '1:1:-']);
  });

  it('an entry sticking out of the range, or starting inside another, is not shown', () => {
    const out = [E({ reg: 11, name: 'big', type: 'f32' })]; // needs 11,12 but range ends at 11
    expect(names(layoutRows(10, 2, out, 1, 'holding'))).toEqual(['0:1:-', '1:1:-']);
    const inside = [E({ reg: 10, name: 'wide', type: 'f32' }), E({ reg: 11, name: 'inner' })];
    expect(names(layoutRows(10, 3, inside, 1, 'holding'))).toEqual(['0:2:wide', '2:1:-']);
  });

  it('first entry wins on duplicate registers; rows cover the range exactly once', () => {
    const entries = [E({ reg: 5, name: 'first' }), E({ reg: 5, name: 'second' })];
    const rows = layoutRows(5, 4, entries, 1, 'holding');
    expect(rows[0]!.entry!.name).toBe('first');
    expect(rows.reduce((n, r) => n + r.words, 0)).toBe(4);
  });

  it('is fast for a big range', () => {
    const entries = Array.from({ length: 5000 }, (_, i) =>
      E({ reg: i * 2, name: `e${i}`, type: 'f32' }),
    );
    const t = performance.now();
    const rows = layoutRows(0, 10000, entries, 1, 'holding');
    expect(rows).toHaveLength(5000);
    expect(performance.now() - t).toBeLessThan(200);
  });
});

describe('parseCsv', () => {
  it('handles quotes, commas, newlines in fields and CRLF', () => {
    expect(parseCsv('a,b\r\n"x,1","say ""hi"""\r\n"multi\nline",z\r\n')).toEqual([
      ['a', 'b'],
      ['x,1', 'say "hi"'],
      ['multi\nline', 'z'],
    ]);
  });
  it('skips blank lines, strips a BOM, keeps empty cells, no trailing newline needed', () => {
    expect(parseCsv('﻿a,,c\n\n\nd,e,f')).toEqual([
      ['a', '', 'c'],
      ['d', 'e', 'f'],
    ]);
    expect(parseCsv('')).toEqual([]);
    expect(parseCsv('\n\n')).toEqual([]);
  });
  it('keeps a quoted empty field as a row of one empty cell only when other cells exist', () => {
    expect(parseCsv('a,""\n')).toEqual([['a', '']]);
  });
});

describe('register map CSV', () => {
  const map: RegisterMap = {
    id: 'm',
    name: 'M',
    entries: [
      E({
        reg: 0,
        name: 'V_L1',
        type: 'f32',
        wordOrder: 'CDAB',
        scale: 1,
        offset: 0,
        unit: 'V',
        plot: true,
      }),
      E({ reg: 2, name: 'Name, "quoted"', type: 'ascii', length: 4 }),
      E({ slave: 3, table: 'input', reg: 10, name: 'Status', type: 'bitfield', plot: false }),
      E({ table: 'coils', reg: 1, name: 'Relay', type: 'u16' }),
    ],
  };

  it('round-trips exactly', () => {
    const r = parseRegisterMapCsv(registerMapToCsv(map));
    expect(r.errors).toEqual([]);
    expect(r.entries).toEqual(map.entries);
  });

  it('writes a header and CRLF line endings', () => {
    const csv = registerMapToCsv(map);
    expect(csv.split('\r\n')[0]).toBe(
      'slave,table,reg,name,type,wordOrder,scale,offset,unit,plot,length',
    );
    expect(csv.endsWith('\r\n')).toBe(true);
  });

  it('minimal columns, any order, any case, with defaults', () => {
    const r = parseRegisterMapCsv('Type,NAME,Reg\nf32,Voltage,100\nu16,Count,102\n');
    expect(r.errors).toEqual([]);
    expect(r.entries).toEqual([
      { slave: 1, table: 'holding', reg: 100, name: 'Voltage', type: 'f32' },
      { slave: 1, table: 'holding', reg: 102, name: 'Count', type: 'u16' },
    ]);
  });

  it('plot accepts true/yes/1/x and false/no/0/blank', () => {
    const r = parseRegisterMapCsv(
      'reg,name,type,plot\n0,a,u16,YES\n1,b,u16,x\n2,c,u16,no\n3,d,u16,\n4,e,u16,1\n',
    );
    expect(r.entries.map((e) => e.plot)).toEqual([true, true, false, undefined, true]);
  });

  it('reports line-numbered problems and imports nothing partially useful', () => {
    const r = parseRegisterMapCsv(
      'reg,name,type,scale\n0,ok,u16,1\n1,bad type,float,1\nx,bad reg,u16,1\n2,bad scale,u16,fast\n3,over,f64,\n',
    );
    expect(r.entries.map((e) => e.name)).toEqual(['ok', 'over']);
    expect(r.errors).toEqual([
      expect.stringMatching(/^Line 3 \("bad type"\): type must be one of/),
      'Line 4: reg must be a number',
      'Line 5: scale must be a number',
    ]);
  });

  it('missing columns, empty and garbage input', () => {
    expect(parseRegisterMapCsv('name,type\nx,u16').errors[0]).toMatch(/Missing column: reg/);
    expect(parseRegisterMapCsv('foo,bar').errors[0]).toMatch(/Missing columns: reg, name, type/);
    expect(parseRegisterMapCsv('').errors).toEqual(['The file is empty.']);
    expect(parseRegisterMapCsv('reg,name,type\n,x,u16').errors[0]).toMatch(
      /Line 2: reg is required/,
    );
  });

  it('tolerates short rows', () => {
    const r = parseRegisterMapCsv('reg,name,type,unit\n5,x,u16\n');
    expect(r.errors).toEqual([]);
    expect(r.entries[0]).toEqual({ slave: 1, table: 'holding', reg: 5, name: 'x', type: 'u16' });
  });
});
