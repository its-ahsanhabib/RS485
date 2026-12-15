import {
  cleanNumber,
  decodeEntry,
  entryWords,
  layoutRows,
  formatModicon,
  type RowLayout,
  type RegisterTableName,
} from '../../decode/registerMap';
import { decodeValue, formatValue } from '../../decode/dataTypes';
import type { PollStore, ResolvedJob } from './pollEngine';
import type { RegisterMapEntry } from '../../store/types';
import { fmtClock } from '../../util/time';

export const FLASH_MS = 700;

export interface GridRow {
  /** Zero-based protocol address of the first register. */
  addr: number;
  modicon: string;
  name: string;
  unit: string;
  /** Raw registers in hex (or 0/1 for coils). */
  raw: string;
  /** Decoded value ('—' before the first successful read). */
  text: string;
  /** Wall-clock time of the last successful read. */
  updated: string;
  /** Value changed within the last FLASH_MS. */
  flash: boolean;
  error: string | null;
  words: number;
}

const hex4 = (n: number) => n.toString(16).toUpperCase().padStart(4, '0');

/**
 * Turn one layout row into what the grid shows. Cheap enough to call for the visible rows on every
 * refresh (the full table is never materialised).
 */
export function buildRow(
  layout: RowLayout,
  store: PollStore,
  table: RegisterTableName,
  now: number,
  timeOrigin: number,
): GridRow {
  const { offset, words, entry } = layout;
  const addr = store.start + offset;
  const isBits = table === 'coils' || table === 'discrete';

  let allValid = true;
  let updatedAt = Infinity;
  let changedAt = 0;
  let error: string | null = null;
  for (let k = offset; k < offset + words; k++) {
    if (!store.valid[k]) allValid = false;
    updatedAt = Math.min(updatedAt, store.updatedAt[k]!);
    changedAt = Math.max(changedAt, store.changedAt[k]!);
    error ??= store.errors[k] ?? null;
  }
  const regs = Array.from(store.values.subarray(offset, offset + words));

  let text = '—';
  let raw = '—';
  if (allValid) {
    raw = isBits ? regs.map((r) => (r ? '1' : '0')).join(' ') : regs.map(hex4).join(' ');
    if (entry) text = decodeEntry(entry, regs).text;
    else if (isBits) text = regs[0] ? 'ON' : 'OFF';
    else text = formatValue(decodeValue(regs, 'u16'), 'u16');
  }
  return {
    addr,
    modicon: formatModicon(table, addr),
    name: entry?.name ?? '',
    unit: entry?.unit ?? '',
    raw,
    text,
    updated:
      allValid && Number.isFinite(updatedAt) && updatedAt > 0
        ? fmtClock(timeOrigin + updatedAt)
        : '—',
    flash: changedAt > 0 && now - changedAt < FLASH_MS,
    error,
    words,
  };
}

/** One plottable value, emitted after every completed polling cycle (used by the plot mode). */
export interface PollSample {
  /** `performance.now()` of the newest register behind this value. */
  t: number;
  /** Stable id for the series: slave:table:register. */
  key: string;
  name: string;
  unit?: string;
  value: number;
}

/**
 * Values of mapped entries marked `plot` whose registers were all refreshed since `cycleStart`.
 * An entry that spans a chunk boundary is fine: it is read from the store after the whole cycle.
 */
export function collectSamples(
  job: ResolvedJob,
  store: PollStore,
  entries: readonly RegisterMapEntry[],
  cycleStart: number,
): PollSample[] {
  const out: PollSample[] = [];
  for (const row of layoutRows(job.start, job.count, entries, job.slave, job.table)) {
    const e = row.entry;
    if (!e || !e.plot) continue;
    let fresh = true;
    let newest = 0;
    for (let k = row.offset; k < row.offset + entryWords(e); k++) {
      if (!store.valid[k] || store.updatedAt[k]! < cycleStart) fresh = false;
      newest = Math.max(newest, store.updatedAt[k]!);
    }
    if (!fresh) continue;
    const d = decodeEntry(e, Array.from(store.values.subarray(row.offset, row.offset + row.words)));
    if (d.value === null || !Number.isFinite(d.value)) continue;
    out.push({
      t: newest,
      key: `${e.slave}:${e.table}:${e.reg}`,
      name: e.name,
      unit: e.unit,
      value: cleanNumber(d.value),
    });
  }
  return out;
}
