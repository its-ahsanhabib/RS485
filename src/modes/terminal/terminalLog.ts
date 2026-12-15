import { RingBuffer } from '../../util/ring';
import { onBusEvent, onNotice } from '../../app/connection';

export const MAX_LINES = 50_000;
/** Long chunks are split so every log row has the same height (needed for virtual scrolling). */
export const BYTES_PER_LINE = 32;

export type LineKind = 'tx' | 'rx' | 'info' | 'error';

export interface LogLine {
  /** Monotonic, never reused, survives `clear()`. */
  seq: number;
  kind: LineKind;
  /** `performance.now()` of the event. */
  t: number;
  /** Wall-clock ms since the epoch. */
  wallMs: number;
  bytes: Uint8Array;
  text: string;
  /** Continuation of the previous line (same chunk). */
  cont: boolean;
}

export class TerminalLog {
  private ring: RingBuffer<LogLine>;
  private seq = 0;
  private listeners = new Set<() => void>();

  constructor(
    capacity = MAX_LINES,
    private timeOrigin: () => number = () => performance.timeOrigin,
  ) {
    this.ring = new RingBuffer<LogLine>(capacity);
  }

  get length(): number {
    return this.ring.length;
  }
  /** Lines ever added (including evicted and cleared ones). */
  get totalAdded(): number {
    return this.seq;
  }
  get capacity(): number {
    return this.ring.capacity;
  }

  at(i: number): LogLine | undefined {
    return this.ring.at(i);
  }

  /**
   * How many lines are visible when the view froze at `limitSeq` (a `totalAdded` value taken when
   * the user paused). `null` means live: everything is visible.
   */
  visibleLength(limitSeq: number | null): number {
    if (limitSeq === null) return this.ring.length;
    const firstSeq = this.seq - this.ring.length;
    return Math.max(0, Math.min(this.ring.length, limitSeq - firstSeq));
  }

  addBytes(kind: 'tx' | 'rx', bytes: Uint8Array, t: number): void {
    if (bytes.length === 0) return;
    const wallMs = this.timeOrigin() + t;
    for (let o = 0; o < bytes.length; o += BYTES_PER_LINE) {
      this.ring.push({
        seq: this.seq++,
        kind,
        t,
        wallMs,
        bytes: bytes.slice(o, o + BYTES_PER_LINE),
        text: '',
        cont: o > 0,
      });
    }
    this.notify();
  }

  addNotice(kind: 'info' | 'error', text: string, t: number): void {
    this.ring.push({
      seq: this.seq++,
      kind,
      t,
      wallMs: this.timeOrigin() + t,
      bytes: new Uint8Array(0),
      text,
      cont: false,
    });
    this.notify();
  }

  clear(): void {
    this.ring.clear();
    this.notify();
  }

  subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  private notify(): void {
    for (const cb of this.listeners) cb();
  }
}

export const terminalLog = new TerminalLog();

let attached = false;
/** Start recording bus traffic into the shared log (once; it keeps running while other modes show). */
export function attachTerminalLog(): void {
  if (attached) return;
  attached = true;
  onBusEvent((e) => terminalLog.addBytes(e.dir, e.bytes, e.t));
  onNotice((n) => terminalLog.addNotice(n.level, n.text, n.t));
}
