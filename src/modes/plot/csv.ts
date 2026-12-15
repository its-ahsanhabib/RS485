import { csvRow } from '../../store/csv';
import type { SeriesStore } from './seriesStore';

export interface CsvRange {
  /** Unix seconds; rows outside [x0, x1] are left out. */
  x0: number;
  x1: number;
  /** Series (indices into the store) to include. */
  series: readonly number[];
}

const iso = (sec: number) => new Date(sec * 1000).toISOString();

/**
 * The visible part of the plot as CSV: `time` (ISO, UTC), `t_s` (seconds since the first exported
 * row), then one column per series named `name (unit)`. A missing value is an empty cell.
 */
export function plotToCsv(store: SeriesStore, range: CsvRange): string {
  const r0 = store.lowerBound(range.x0);
  let r1 = store.lowerBound(range.x1);
  while (r1 < store.rows && store.xAt(r1) <= range.x1) r1++;
  const head = [
    'time',
    't_s',
    ...range.series.map((s) => {
      const m = store.meta[s]!;
      return m.unit ? `${m.name} (${m.unit})` : m.name;
    }),
  ];
  const lines = [csvRow(head)];
  const t0 = r0 < r1 ? store.xAt(r0) : 0;
  for (let r = r0; r < r1; r++) {
    const x = store.xAt(r);
    lines.push(
      csvRow([iso(x), (x - t0).toFixed(3), ...range.series.map((s) => store.valueAt(s, r))]),
    );
  }
  return lines.join('\r\n') + '\r\n';
}
