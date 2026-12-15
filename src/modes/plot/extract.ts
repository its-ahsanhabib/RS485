import {
  cleanNumber,
  decodeEntry,
  entryWords,
  type RegisterTableName,
} from '../../decode/registerMap';
import type { RegisterMapEntry } from '../../store/types';
import type { PlotSample } from './seriesStore';

export const seriesKey = (e: Pick<RegisterMapEntry, 'slave' | 'table' | 'reg'>) =>
  `${e.slave}:${e.table}:${e.reg}`;

/** The decoded fields of a paired response, as the sniffer / capture hold them. */
export interface ResponseFields {
  registers?: unknown;
  bits?: unknown;
  startAddress?: unknown;
  table?: unknown;
}

/**
 * Values of mapped entries (marked `plot`) that a response carries. The response needs the start
 * address it inherited from its request; an orphan response has none and yields nothing.
 * An entry is used only if all of its registers are inside the response.
 */
export function extractSamples(
  slave: number,
  fields: ResponseFields | null | undefined,
  entries: readonly RegisterMapEntry[],
): PlotSample[] {
  if (!fields || typeof fields.startAddress !== 'number' || typeof fields.table !== 'string')
    return [];
  const start = fields.startAddress;
  const table = fields.table as RegisterTableName;
  const data: number[] | null = Array.isArray(fields.registers)
    ? (fields.registers as number[])
    : Array.isArray(fields.bits)
      ? (fields.bits as boolean[]).map((b) => (b ? 1 : 0))
      : null;
  if (!data) return [];

  const out: PlotSample[] = [];
  for (const e of entries) {
    if (!e.plot || e.slave !== slave || e.table !== table) continue;
    const words = entryWords(e);
    const off = e.reg - start;
    if (off < 0 || off + words > data.length) continue;
    const d = decodeEntry(e, data.slice(off, off + words));
    if (d.value === null || !Number.isFinite(d.value)) continue;
    out.push({
      key: seriesKey(e),
      name: e.name || `${e.table} ${e.reg}`,
      unit: e.unit,
      value: cleanNumber(d.value),
    });
  }
  return out;
}
