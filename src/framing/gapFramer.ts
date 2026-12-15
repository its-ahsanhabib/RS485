import { charTimeMs, type BusSettings } from '../transport/types';

export const DEFAULT_MIN_GAP_MS = 2;
export const DEFAULT_SLACK_MS = 1.5;
/** Safety valve: continuous noise must not grow the buffer without bound. */
export const MAX_FRAME_BYTES = 4096;

/**
 * Silence that ends a frame: `max(minGapMs, 3.5 × character time) + slackMs`, where the character
 * time is (1 start + data bits + parity bit + stop bits) / baud. A fixed `bus.interFrameMs`
 * replaces the 3.5-character term.
 */
export function gapThresholdMs(
  bus: BusSettings,
  minGapMs: number = DEFAULT_MIN_GAP_MS,
  slackMs: number = DEFAULT_SLACK_MS,
): number {
  const base = bus.interFrameMs ?? 3.5 * charTimeMs(bus);
  return Math.max(minGapMs, base) + slackMs;
}

export interface RawFrame {
  bytes: Uint8Array;
  /** Arrival time of the first chunk of the frame. */
  tStart: number;
  /** Arrival time of the last chunk of the frame. */
  tEnd: number;
}

export interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(id: unknown): void;
}

const defaultTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

export interface GapFramerOptions {
  bus: BusSettings;
  minGapMs?: number;
  slackMs?: number;
  onFrame: (frame: RawFrame) => void;
  timers?: Timers;
}

/**
 * Groups received chunks into frames by silence. A frame ends when the next chunk arrives after
 * more than the threshold, or when an idle timer fires (so the last frame is delivered without
 * waiting for more traffic). Chunks closer together than the threshold are one frame, which
 * re-joins a frame that the USB adapter delivered in pieces.
 */
export class GapFramer {
  private bus: BusSettings;
  private minGapMs: number;
  private slackMs: number;
  private readonly onFrame: (f: RawFrame) => void;
  private readonly timers: Timers;
  private chunks: Uint8Array[] = [];
  private size = 0;
  private tStart = 0;
  private tLast = 0;
  private timer: unknown = null;

  constructor(opts: GapFramerOptions) {
    this.bus = { ...opts.bus };
    this.minGapMs = opts.minGapMs ?? DEFAULT_MIN_GAP_MS;
    this.slackMs = opts.slackMs ?? DEFAULT_SLACK_MS;
    this.onFrame = opts.onFrame;
    this.timers = opts.timers ?? defaultTimers;
  }

  get thresholdMs(): number {
    return gapThresholdMs(this.bus, this.minGapMs, this.slackMs);
  }

  /** Change settings on the fly (e.g. the user nudges the slack while sniffing). */
  setOptions(o: { bus?: BusSettings; minGapMs?: number; slackMs?: number }): void {
    if (o.bus) this.bus = { ...o.bus };
    if (o.minGapMs !== undefined) this.minGapMs = o.minGapMs;
    if (o.slackMs !== undefined) this.slackMs = o.slackMs;
    if (this.size > 0) this.arm();
  }

  /** `t` is the arrival time of the chunk in ms (`performance.now()` domain). */
  push(bytes: Uint8Array, t: number): void {
    if (bytes.length === 0) return;
    if (this.size > 0 && t - this.tLast > this.thresholdMs) this.emit();
    if (this.size === 0) this.tStart = t;
    this.chunks.push(bytes);
    this.size += bytes.length;
    this.tLast = t;
    if (this.size >= MAX_FRAME_BYTES) this.emit();
    else this.arm();
  }

  /** Deliver whatever is buffered now. */
  flush(): void {
    this.emit();
  }

  /** Throw away buffered bytes without delivering them. */
  reset(): void {
    this.disarm();
    this.chunks = [];
    this.size = 0;
  }

  private arm(): void {
    this.disarm();
    // Timers have whole-millisecond resolution; rounding up keeps the idle flush from firing
    // before the gap rule itself would say the frame has ended.
    this.timer = this.timers.set(() => {
      this.timer = null;
      this.emit();
    }, Math.ceil(this.thresholdMs));
  }

  private disarm(): void {
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
  }

  private emit(): void {
    if (this.size === 0) return;
    this.disarm();
    const bytes = new Uint8Array(this.size);
    let o = 0;
    for (const c of this.chunks) {
      bytes.set(c, o);
      o += c.length;
    }
    const frame: RawFrame = { bytes, tStart: this.tStart, tEnd: this.tLast };
    this.chunks = [];
    this.size = 0;
    this.onFrame(frame);
  }
}
