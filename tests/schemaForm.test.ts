import { describe, expect, it } from 'vitest';
import {
  coerceFields,
  defaultRaw,
  isVisible,
  parseBitList,
  parseInteger,
  parseU16List,
  rawFromFields,
} from '../src/protocols/schemaForm';
import { modbusRtu } from '../src/protocols/modbusRtu';
import type { FieldsSchema } from '../src/protocols/types';
import {
  getProtocol,
  listProtocols,
  registerProtocol,
  unregisterProtocol,
} from '../src/protocols/registry';

const schema = modbusRtu.fieldsSchema;

describe('parsers', () => {
  it('parseInteger: decimal, hex, signs, junk', () => {
    expect(parseInteger('12')).toBe(12);
    expect(parseInteger(' 0x1F ')).toBe(31);
    expect(parseInteger('-5')).toBe(-5);
    expect(parseInteger('1.5')).toBeNull();
    expect(parseInteger('')).toBeNull();
    expect(parseInteger('0xZZ')).toBeNull();
  });
  it('parseU16List', () => {
    expect(parseU16List('1, 0x10  -2;65535').values).toEqual([1, 16, -2, 65535]);
    expect(parseU16List('70000').error).toMatch(/16 bits/);
    expect(parseU16List('1, a').error).toMatch(/"a"/);
    expect(parseU16List('').values).toEqual([]);
  });
  it('parseBitList', () => {
    expect(parseBitList('1 0,1;1').values).toEqual([true, false, true, true]);
    expect(parseBitList('1011').values).toEqual([true, false, true, true]);
    expect(parseBitList('102').error).toMatch(/"2"/);
  });
});

describe('visibility', () => {
  it('shows fields by the controlling function code', () => {
    const vis = (fc: string) => coerceFields(schema, { ...defaultRaw(schema), fc }).visible;
    expect(vis('3')).toEqual(['slave', 'fc', 'start', 'count', 'allowOutOfSpec']);
    expect(vis('5')).toEqual(['slave', 'fc', 'start', 'coil', 'allowOutOfSpec']);
    expect(vis('6')).toEqual(['slave', 'fc', 'start', 'value', 'allowOutOfSpec']);
    expect(vis('15')).toEqual(['slave', 'fc', 'start', 'coils', 'allowOutOfSpec']);
    expect(vis('16')).toEqual(['slave', 'fc', 'start', 'values', 'allowOutOfSpec']);
    expect(vis('23')).toEqual([
      'slave',
      'fc',
      'readStart',
      'readCount',
      'writeStart',
      'values',
      'allowOutOfSpec',
    ]);
    expect(vis('0x2B')).toEqual(['slave', 'fc', 'data', 'allowOutOfSpec']);
  });

  it('hides dependents while the controlling field is unparsable', () => {
    const r = coerceFields(schema, { ...defaultRaw(schema), fc: 'abc' });
    expect(r.errors.fc).toBeTruthy();
    expect(r.visible).toEqual(['slave', 'fc', 'allowOutOfSpec']);
  });

  it('isVisible handles in / not / none', () => {
    const p = { type: 'integer' as const };
    expect(isVisible(p, {})).toBe(true);
    expect(isVisible({ ...p, 'x-showWhen': { fc: [3] } }, { fc: 3 })).toBe(true);
    expect(isVisible({ ...p, 'x-showWhen': { fc: [3] } }, { fc: 4 })).toBe(false);
    expect(isVisible({ ...p, 'x-showWhen': { fc: { not: [3] } } }, { fc: 4 })).toBe(true);
    expect(isVisible({ ...p, 'x-showWhen': { fc: { not: [3] } } }, { fc: 3 })).toBe(false);
  });
});

describe('coerceFields', () => {
  it('defaults give a valid FC03 request', () => {
    const r = coerceFields(schema, defaultRaw(schema));
    expect(r.errors).toEqual({});
    expect(r.fields).toEqual({ slave: 1, fc: 3, start: 0, count: 10, allowOutOfSpec: false });
  });

  it('reports missing, malformed and out-of-range values per field', () => {
    const r = coerceFields(schema, {
      ...defaultRaw(schema),
      slave: '',
      start: 'x',
      count: '70000',
    });
    expect(r.errors.slave).toBe('Required');
    expect(r.errors.start).toMatch(/whole number/);
    expect(r.errors.count).toMatch(/between 0 and 65535/);
  });

  it('ignores errors in hidden fields', () => {
    const r = coerceFields(schema, {
      ...defaultRaw(schema),
      fc: '5',
      count: 'garbage',
      values: 'zzz',
    });
    expect(r.errors).toEqual({});
    expect(r.fields).not.toHaveProperty('count');
  });

  it('normalises hex data and produces JSON-safe values', () => {
    const r = coerceFields(schema, { ...defaultRaw(schema), fc: '0x2B', data: '0e,01 0x00' });
    expect(r.fields.data).toBe('0E 01 00');
    expect(JSON.parse(JSON.stringify(r.fields))).toEqual(r.fields);
    const w = coerceFields(schema, { ...defaultRaw(schema), fc: '16', values: '1, 2' });
    expect(w.fields.values).toEqual([1, 2]);
  });

  it('empty lists are errors', () => {
    expect(
      coerceFields(schema, { ...defaultRaw(schema), fc: '16', values: ' ' }).errors.values,
    ).toMatch(/at least one/);
    expect(
      coerceFields(schema, { ...defaultRaw(schema), fc: '15', coils: '' }).errors.coils,
    ).toMatch(/at least one/);
  });
});

describe('rawFromFields', () => {
  it('loads saved typed fields back into the form', () => {
    const fields = { slave: 5, fc: 16, start: 100, values: [1, 2, 3], allowOutOfSpec: true };
    const raw = rawFromFields(schema, fields);
    expect(raw).toMatchObject({
      slave: '5',
      fc: '16',
      start: '100',
      values: '1, 2, 3',
      allowOutOfSpec: true,
    });
    expect(coerceFields(schema, raw).fields).toMatchObject(fields);
    expect(rawFromFields(schema, { fc: 15, coils: [true, false, true] }).coils).toBe('1 0 1');
  });
});

describe('registry', () => {
  it('ships Modbus RTU and accepts new plugins with one call', () => {
    expect(getProtocol('modbus-rtu')).toBe(modbusRtu);
    const mini: FieldsSchema = { type: 'object', properties: {} };
    registerProtocol({ ...modbusRtu, id: 'test-proto', label: 'Test', fieldsSchema: mini });
    expect(listProtocols().map((p) => p.id)).toContain('test-proto');
    unregisterProtocol('test-proto');
    expect(getProtocol('test-proto')).toBeUndefined();
  });
});
