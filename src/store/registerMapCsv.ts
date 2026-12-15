import { csvRow, parseCsv } from './csv';
import { validateEntry } from '../decode/registerMap';
import type { WordOrder } from '../decode/dataTypes';
import type { RegisterMap, RegisterMapEntry } from './types';

export const MAP_CSV_COLUMNS = [
  'slave',
  'table',
  'reg',
  'name',
  'type',
  'wordOrder',
  'scale',
  'offset',
  'unit',
  'plot',
  'length',
] as const;

export function registerMapToCsv(map: RegisterMap): string {
  const rows = [csvRow([...MAP_CSV_COLUMNS])];
  for (const e of map.entries) {
    rows.push(
      csvRow([
        e.slave,
        e.table,
        e.reg,
        e.name,
        e.type,
        e.wordOrder,
        e.scale,
        e.offset,
        e.unit,
        e.plot === undefined ? '' : e.plot ? 'true' : 'false',
        e.length,
      ]),
    );
  }
  return rows.join('\r\n') + '\r\n';
}

export interface MapCsvResult {
  entries: RegisterMapEntry[];
  /** Line-numbered problems. If any exist, nothing should be imported. */
  errors: string[];
}

const TRUE = new Set(['true', '1', 'yes', 'y', 'x']);
const FALSE = new Set(['false', '0', 'no', 'n', '']);

/**
 * Read a register map from CSV. Required columns: `reg`, `name`, `type`. Optional: `slave` (1),
 * `table` (holding), `wordOrder`, `scale`, `offset`, `unit`, `plot`, `length`. Column order is free
 * and names are case-insensitive. Never throws.
 */
export function parseRegisterMapCsv(text: string): MapCsvResult {
  const rows = parseCsv(text);
  if (rows.length === 0) return { entries: [], errors: ['The file is empty.'] };
  const header = rows[0]!.map((h) => h.trim().toLowerCase());
  const col = (name: string) => header.indexOf(name.toLowerCase());
  const missing = ['reg', 'name', 'type'].filter((c) => col(c) < 0);
  if (missing.length) {
    return {
      entries: [],
      errors: [
        `Missing column${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}. Expected a header like: ${MAP_CSV_COLUMNS.join(',')}`,
      ],
    };
  }

  const entries: RegisterMapEntry[] = [];
  const errors: string[] = [];
  for (let r = 1; r < rows.length; r++) {
    const cells = rows[r]!;
    const get = (name: string): string => {
      const i = col(name);
      return i >= 0 ? (cells[i] ?? '').trim() : '';
    };
    const line = `Line ${r + 1}`;
    const num = (name: string): number | undefined | null => {
      const v = get(name);
      if (v === '') return undefined;
      const n = Number(v);
      return Number.isFinite(n) ? n : null; // null = present but not a number
    };

    const slave = num('slave');
    const reg = num('reg');
    const scale = num('scale');
    const offset = num('offset');
    const length = num('length');
    const bad = [
      slave === null && 'slave',
      reg === null && 'reg',
      scale === null && 'scale',
      offset === null && 'offset',
      length === null && 'length',
    ].filter(Boolean);
    if (bad.length) {
      errors.push(`${line}: ${bad.join(', ')} must be a number`);
      continue;
    }
    // the checks above rule out `null`; narrow for the type checker
    const sc = scale as number | undefined;
    const off = offset as number | undefined;
    const len = length as number | undefined;
    const plotText = get('plot').toLowerCase();
    if (!TRUE.has(plotText) && !FALSE.has(plotText)) {
      errors.push(`${line}: plot must be true or false`);
      continue;
    }

    const entry: RegisterMapEntry = {
      slave: slave ?? 1,
      table: (get('table').toLowerCase() || 'holding') as RegisterMapEntry['table'],
      reg: reg as number,
      name: get('name'),
      type: get('type').toLowerCase() as RegisterMapEntry['type'],
      ...(get('wordOrder') ? { wordOrder: get('wordOrder').toUpperCase() as WordOrder } : {}),
      ...(sc !== undefined ? { scale: sc } : {}),
      ...(off !== undefined ? { offset: off } : {}),
      ...(get('unit') ? { unit: get('unit') } : {}),
      ...(plotText ? { plot: TRUE.has(plotText) } : {}),
      ...(len !== undefined ? { length: len } : {}),
    };
    if (reg === undefined) {
      errors.push(`${line}: reg is required`);
      continue;
    }
    const problems = validateEntry(entry);
    if (problems.length) errors.push(`${line} ("${entry.name}"): ${problems.join('; ')}`);
    else entries.push(entry);
  }
  return { entries, errors };
}
