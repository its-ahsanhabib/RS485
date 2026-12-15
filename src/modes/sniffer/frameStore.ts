import { RingBuffer } from '../../util/ring';
import type { SniffFrame } from './pipeline';

export interface FrameFilter {
  slave: number | null;
  fc: number | null;
  crc: 'all' | 'ok' | 'bad';
  text: string;
}

export const NO_FILTER: FrameFilter = { slave: null, fc: null, crc: 'all', text: '' };

export const isFilterActive = (f: FrameFilter): boolean =>
  f.slave !== null || f.fc !== null || f.crc !== 'all' || f.text.trim() !== '';

/** Function code without the exception bit, so FC03 also finds its exception responses. */
const baseFc = (fc: number | null) => (fc === null ? null : fc & 0x7f);

export function matchesFilter(f: SniffFrame, flt: FrameFilter): boolean {
  if (flt.slave !== null && f.slave !== flt.slave) return false;
  if (flt.fc !== null && baseFc(f.fc) !== flt.fc) return false;
  if (flt.crc === 'ok' && !f.crcOk) return false;
  if (flt.crc === 'bad' && f.crcOk) return false;
  const words = flt.text.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length) {
    const hex = f.hex.toLowerCase();
    const hay = `${hex}\n${hex.replace(/ /g, '')}\n${f.summary.toLowerCase()}\n${f.kind}\n#${f.n}`;
    if (!words.every((w) => hay.includes(w))) return false;
  }
  return true;
}

/**
 * The frame table's data: a ring buffer of the newest frames plus, when a filter is active, an
 * index of matching frames that is kept up to date as frames arrive (no rescans per redraw).
 */
export class FrameStore {
  private ring: RingBuffer<SniffFrame>;
  private seq = 0;
  private filter: FrameFilter = NO_FILTER;
  private active = false;
  private matches: number[] = [];
  private head = 0;
  readonly slavesSeen = new Set<number>();
  readonly fcsSeen = new Set<number>();

  constructor(capacity = 50_000) {
    this.ring = new RingBuffer<SniffFrame>(capacity);
  }

  get capacity(): number {
    return this.ring.capacity;
  }
  /** Frames ever added. */
  get totalAdded(): number {
    return this.seq;
  }
  /** Sequence number of the oldest frame still held. */
  get firstSeq(): number {
    return this.seq - this.ring.length;
  }
  /** Frames held (ignoring the filter). */
  get length(): number {
    return this.ring.length;
  }

  add(frame: SniffFrame): void {
    if (frame.n !== this.seq) throw new RangeError(`expected frame ${this.seq}, got ${frame.n}`);
    this.ring.push(frame);
    this.seq++;
    if (frame.slave !== null) this.slavesSeen.add(frame.slave);
    if (frame.fc !== null) this.fcsSeen.add(frame.fc & 0x7f);
    if (this.active && matchesFilter(frame, this.filter)) this.matches.push(frame.n);
  }

  /** A frame by sequence number, or undefined if it was evicted or never existed. */
  getBySeq(n: number): SniffFrame | undefined {
    if (n < this.firstSeq || n >= this.seq) return undefined;
    return this.ring.at(n - this.firstSeq);
  }

  setFilter(filter: FrameFilter): void {
    this.filter = { ...filter };
    this.active = isFilterActive(filter);
    this.matches = [];
    this.head = 0;
    if (!this.active) return;
    for (let i = 0; i < this.ring.length; i++) {
      const f = this.ring.at(i)!;
      if (matchesFilter(f, this.filter)) this.matches.push(f.n);
    }
  }

  /** Rows in the filtered view. */
  get viewLength(): number {
    if (!this.active) return this.ring.length;
    this.trim();
    return this.matches.length - this.head;
  }

  viewAt(i: number): SniffFrame | undefined {
    if (!this.active) return this.ring.at(i);
    this.trim();
    const n = this.matches[this.head + i];
    return n === undefined ? undefined : this.getBySeq(n);
  }

  clear(): void {
    this.ring.clear();
    this.matches = [];
    this.head = 0;
    // sequence numbers keep counting so pairing references stay unambiguous
  }

  /** Drop index entries whose frames were evicted from the ring. */
  private trim(): void {
    const first = this.firstSeq;
    while (this.head < this.matches.length && this.matches[this.head]! < first) this.head++;
    if (this.head > 1024 && this.head * 2 > this.matches.length) {
      this.matches = this.matches.slice(this.head);
      this.head = 0;
    }
  }
}
