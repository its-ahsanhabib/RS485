/** Palette slots available (the validated categorical palette has 8 hues; a 9th is never invented). */
export const MAX_SERIES = 8;
/** Default rows kept (~2.8 h at 10 Hz). Older rows are dropped first. */
export const DEFAULT_CAPACITY = 100_000;

export interface PlotSample {
  key: string;
  name: string;
  unit?: string;
  value: number;
}

export interface SeriesMeta {
  key: string;
  name: string;
  unit: string;
  /** Colour slot 0–7, fixed when the series first appears and never reassigned. */
  slot: number;
}

export interface Columns {
  xs: Float64Array;
  ys: Array<Float64Array | Array<number | null>>;
}

/**
 * Time series held as typed arrays: one shared X column (Unix seconds) and one Float64Array per
 * series. A sample batch becomes one row; a series that is missing from a row holds NaN (a gap).
 *
 * The arrays are twice the capacity and used as a sliding window: when the end is reached the live
 * part is copied back to the start, so appends are O(1) amortised and a time window is a
 * contiguous slice that can be handed to the chart without copying.
 */
export class SeriesStore {
  private xs: Float64Array;
  private ys: Float64Array[] = [];
  /** True once a series has had a missing value: it must be handed to the chart with `null` gaps. */
  private gaps: boolean[] = [];
  private start = 0;
  private end = 0;
  readonly meta: SeriesMeta[] = [];
  /** Names of series that didn't fit the palette (more than 8). Their data is not kept. */
  readonly overflow = new Set<string>();
  /** Rows dropped because the capacity was exceeded. */
  dropped = 0;
  /** Bumped when the set of series changes (the chart must be rebuilt). */
  seriesVersion = 0;
  /** Bumped on every batch. */
  dataVersion = 0;

  constructor(readonly capacity = DEFAULT_CAPACITY) {
    this.xs = new Float64Array(capacity * 2);
  }

  get rows(): number {
    return this.end - this.start;
  }
  get firstX(): number | null {
    return this.rows ? this.xs[this.start]! : null;
  }
  get lastX(): number | null {
    return this.rows ? this.xs[this.end - 1]! : null;
  }

  /** Add one row at `tSec` (Unix seconds). X is kept strictly increasing. */
  addBatch(tSec: number, samples: readonly PlotSample[]): void {
    const idxs: number[] = [];
    const vals: number[] = [];
    for (const s of samples) {
      if (!Number.isFinite(s.value)) continue;
      let i = this.meta.findIndex((m) => m.key === s.key);
      if (i < 0) {
        if (this.meta.length >= MAX_SERIES) {
          this.overflow.add(s.name || s.key);
          continue;
        }
        i = this.meta.length;
        this.meta.push({ key: s.key, name: s.name || s.key, unit: s.unit ?? '', slot: i });
        this.ys.push(new Float64Array(this.xs.length).fill(NaN));
        this.gaps.push(this.rows > 0); // earlier rows hold NaN for it
        this.seriesVersion++;
      }
      idxs.push(i);
      vals.push(s.value);
    }
    if (idxs.length === 0) return;

    if (this.rows >= this.capacity) {
      this.start++;
      this.dropped++;
    }
    if (this.end === this.xs.length) this.compact();

    const last = this.lastX;
    const x = last !== null && tSec <= last ? last + 1e-6 : tSec;
    const at = this.end++;
    this.xs[at] = x;
    for (let s = 0; s < this.ys.length; s++) this.ys[s]![at] = NaN;
    for (let k = 0; k < idxs.length; k++) this.ys[idxs[k]!]![at] = vals[k]!;
    if (idxs.length < this.ys.length) {
      for (let s = 0; s < this.ys.length; s++)
        if (Number.isNaN(this.ys[s]![at]!)) this.gaps[s] = true;
    }
    this.dataVersion++;
  }

  private compact(): void {
    const n = this.rows;
    this.xs.copyWithin(0, this.start, this.end);
    for (const y of this.ys) y.copyWithin(0, this.start, this.end);
    this.start = 0;
    this.end = n;
  }

  clear(): void {
    this.start = 0;
    this.end = 0;
    this.dropped = 0;
    this.meta.length = 0;
    this.ys = [];
    this.gaps = [];
    this.overflow.clear();
    this.seriesVersion++;
    this.dataVersion++;
  }

  /** First row (0-based, relative to the oldest kept row) with x ≥ `x`; `rows` if there is none. */
  lowerBound(x: number): number {
    let lo = 0;
    let hi = this.rows;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.xs[this.start + mid]! < x) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  xAt(row: number): number {
    return this.xs[this.start + row]!;
  }

  /** Value of series `s` at `row`, or null for a gap. */
  valueAt(s: number, row: number): number | null {
    const v = this.ys[s]?.[this.start + row];
    return v === undefined || Number.isNaN(v) ? null : v;
  }

  /** Newest value of series `s`. */
  last(s: number): number | null {
    for (let r = this.rows - 1; r >= 0 && r > this.rows - 1000; r--) {
      const v = this.valueAt(s, r);
      if (v !== null) return v;
    }
    return null;
  }

  /** Row whose X is closest to `x`, or -1 when empty. */
  nearestRow(x: number): number {
    if (this.rows === 0) return -1;
    const i = this.lowerBound(x);
    if (i === 0) return 0;
    if (i >= this.rows) return this.rows - 1;
    return x - this.xAt(i - 1) <= this.xAt(i) - x ? i - 1 : i;
  }

  /**
   * Rows [r0, r1) as chart columns. Series without gaps are zero-copy views of the store; a
   * series with gaps is copied with `null` for missing values (the chart's notion of a gap).
   */
  columns(r0: number, r1: number, seriesIdx: readonly number[]): Columns {
    const a = this.start + Math.max(0, r0);
    const b = this.start + Math.min(this.rows, r1);
    const ys = seriesIdx.map((s) => {
      const view = this.ys[s]!.subarray(a, b);
      if (!this.gaps[s]) return view;
      const out = new Array<number | null>(view.length);
      for (let i = 0; i < view.length; i++) out[i] = Number.isNaN(view[i]!) ? null : view[i]!;
      return out;
    });
    return { xs: this.xs.subarray(a, b), ys };
  }
}
