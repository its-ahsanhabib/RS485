import type { RegisterMapEntry } from '../store/types';
import { TYPE_WORDS, decodeValue, formatValue, registersToBytes, type DataType } from './dataTypes';
import { toAscii } from '../util/hex';

export type RegisterTableName = 'coils' | 'discrete' | 'input' | 'holding';

const PREFIX: Record<RegisterTableName, number> = { coils: 0, discrete: 1, input: 3, holding: 4 };

/**
 * Classic Modicon address: table digit followed by the one-based number, e.g. holding 0 → 40001.
 * Numbers above 9999 need a sixth digit (holding 9999 → 410000).
 */
export function modiconAddress(table: RegisterTableName, zeroBased: number): number {
  const n = zeroBased + 1;
  const digits = n > 9999 ? 6 : 5;
  return PREFIX[table] * 10 ** (digits - 1) + n;
}

/** Zero-padded for display: coil 0 → "00001". */
export function formatModicon(table: RegisterTableName, zeroBased: number): string {
  const digits = zeroBased + 1 > 9999 ? 6 : 5;
  return String(modiconAddress(table, zeroBased)).padStart(digits, '0');
}

/** The table a read function code (1–4) addresses. */
export const TABLE_FOR_READ_FC: Record<number, RegisterTableName> = {
  1: 'coils',
  2: 'discrete',
  3: 'holding',
  4: 'input',
};

export const ENTRY_TYPES = ['u16', 'i16', 'u32', 'i32', 'f32', 'f64', 'bitfield', 'ascii'] as const;
export const TABLES: readonly RegisterTableName[] = ['holding', 'input', 'coils', 'discrete'];
export const isBitTable = (t: RegisterTableName) => t === 'coils' || t === 'discrete';

/** Registers (or bits, for coil tables) an entry occupies. */
export function entryWords(e: RegisterMapEntry): number {
  if (isBitTable(e.table)) return 1;
  if (e.type === 'ascii') return Math.max(1, Math.floor(e.length ?? 1));
  if (e.type === 'bitfield') return 1;
  return TYPE_WORDS[e.type as DataType];
}

export interface DecodedEntry {
  /** What to show. */
  text: string;
  /** Numeric value (after scale and offset) for plotting; null for text. */
  value: number | null;
}

/** Drop floating-point noise (0.1 × 1198 = 119.80000000000001) for values that are stored or exported. */
export const cleanNumber = (v: number): number =>
  Number.isFinite(v) ? Number(v.toPrecision(12)) : v;

const trimNoise = (v: number, digits: number) => String(Number(v.toPrecision(digits)));

/**
 * Decode one entry from exactly `entryWords(e)` registers (or 0/1 bits).
 * Never throws; a short input gives `text: 'incomplete'`.
 */
export function decodeEntry(e: RegisterMapEntry, regs: ArrayLike<number>): DecodedEntry {
  const words = entryWords(e);
  if (regs.length < words) return { text: 'incomplete', value: null };

  if (isBitTable(e.table)) {
    const on = regs[0] !== 0;
    return { text: on ? 'ON' : 'OFF', value: on ? 1 : 0 };
  }
  if (e.type === 'ascii') {
    const bytes = registersToBytes(Array.from(regs).slice(0, words));
    let end = bytes.length;
    while (end > 0 && (bytes[end - 1] === 0 || bytes[end - 1] === 0x20)) end--;
    return { text: toAscii(bytes.subarray(0, end)), value: null };
  }
  if (e.type === 'bitfield') {
    const v = regs[0]! & 0xffff;
    const set: number[] = [];
    for (let b = 0; b < 16; b++) if (v & (1 << b)) set.push(b);
    const hex = '0x' + v.toString(16).toUpperCase().padStart(4, '0');
    return { text: `${hex} (${set.length ? 'bits ' + set.join(', ') : 'none'})`, value: v };
  }

  const type = e.type as DataType;
  const raw = decodeValue(regs, type, e.wordOrder ?? 'ABCD');
  const scale = e.scale ?? 1;
  const offset = e.offset ?? 0;
  if (scale === 1 && offset === 0) return { text: formatValue(raw, type), value: raw };
  const v = raw * scale + offset;
  if (!Number.isFinite(v)) return { text: formatValue(v, type), value: v };
  return { text: trimNoise(v, type === 'f64' ? 15 : 10), value: v };
}

/** Human-readable problems with an entry (empty = fine). */
export function validateEntry(e: Partial<RegisterMapEntry>): string[] {
  const out: string[] = [];
  const int = (v: unknown, lo: number, hi: number) =>
    typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
  if (!int(e.slave, 0, 255)) out.push('slave must be 0–255');
  if (!TABLES.includes(e.table as RegisterTableName))
    out.push(`table must be one of ${TABLES.join(', ')}`);
  if (!int(e.reg, 0, 65535)) out.push('register must be 0–65535');
  if (typeof e.name !== 'string') out.push('name is required');
  if (!(ENTRY_TYPES as readonly string[]).includes(e.type as string)) {
    out.push(`type must be one of ${ENTRY_TYPES.join(', ')}`);
  }
  if (e.wordOrder !== undefined && !['ABCD', 'BADC', 'CDAB', 'DCBA'].includes(e.wordOrder)) {
    out.push('word order must be ABCD, BADC, CDAB or DCBA');
  }
  if (e.scale !== undefined && !Number.isFinite(e.scale)) out.push('scale must be a number');
  if (e.offset !== undefined && !Number.isFinite(e.offset)) out.push('offset must be a number');
  if (e.length !== undefined && !int(e.length, 1, 125)) out.push('length must be 1–125');
  if (e.reg !== undefined && int(e.reg, 0, 65535) && ENTRY_TYPES.includes(e.type as never)) {
    if (e.reg + entryWords(e as RegisterMapEntry) > 65536)
      out.push('entry runs past register 65535');
  }
  return out;
}

export interface RowLayout {
  /** Index of the first register within the polled range. */
  offset: number;
  words: number;
  /** The map entry shown on this row, or null for a plain (unnamed) register. */
  entry: RegisterMapEntry | null;
}

/**
 * Split a polled range into display rows. An entry that starts at an address claims its registers
 * (a float32 takes two). Entries that start inside another entry, or that stick out of the polled
 * range, are not shown; their registers appear as plain rows. Only entries for this slave and
 * table are used. If two entries start at the same register the first one wins.
 */
export function layoutRows(
  start: number,
  count: number,
  entries: readonly RegisterMapEntry[],
  slave: number,
  table: RegisterTableName,
): RowLayout[] {
  const byReg = new Map<number, RegisterMapEntry>();
  for (const e of entries) {
    if (e.slave === slave && e.table === table && e.reg >= start && e.reg < start + count) {
      if (!byReg.has(e.reg)) byReg.set(e.reg, e);
    }
  }
  const rows: RowLayout[] = [];
  for (let off = 0; off < count;) {
    const e = byReg.get(start + off);
    const words = e ? entryWords(e) : 1;
    if (e && off + words <= count) {
      rows.push({ offset: off, words, entry: e });
      off += words;
    } else {
      rows.push({ offset: off, words: 1, entry: null });
      off += 1;
    }
  }
  return rows;
}
