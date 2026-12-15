import { charTimeMs, type BusSettings } from '../transport/types';
import { GapFramer, type Timers } from './gapFramer';

/** A frame found in the byte stream. */
export interface FoundFrame {
  bytes: Uint8Array;
  /** Arrival time of its first byte, in the `performance.now()` domain. */
  t: number;
  /** Its checksum is valid (a protocol without a checksum always reports true). */
  crcOk: boolean;
  /** Cut out of a chunk that held several frames. */
  split: boolean;
  /** Put back together from fragments that arrived with a gap in between. */
  joined: boolean;
}

export interface FinderOptions {
  bus?: BusSettings;
  minGapMs?: number;
  slackMs?: number;
}

/** Turns received chunks into frames. Pure and passive: it only consumes bytes. */
export interface FrameFinder {
  push(bytes: Uint8Array, t: number): void;
  /** Deliver whatever is buffered (for example when sniffing stops). */
  flush(): void;
  setOptions(o: FinderOptions): void;
  /** Silence that ends a frame, for finders that use it. */
  readonly thresholdMs?: number;
}

export interface FinderConfig extends FinderOptions {
  bus: BusSettings;
  onFrame: (frame: FoundFrame) => void;
  timers?: Timers;
}

const defaultTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

/**
 * Frames separated only by silence, with no checksum or structure assumed. The universal fallback:
 * group by pause and show the bytes.
 */
export class GapFinder implements FrameFinder {
  private framer: GapFramer;

  constructor(cfg: FinderConfig) {
    this.framer = new GapFramer({
      bus: cfg.bus,
      minGapMs: cfg.minGapMs,
      slackMs: cfg.slackMs,
      timers: cfg.timers,
      onFrame: (f) =>
        cfg.onFrame({ bytes: f.bytes, t: f.tStart, crcOk: true, split: false, joined: false }),
    });
  }

  get thresholdMs(): number {
    return this.framer.thresholdMs;
  }
  push(bytes: Uint8Array, t: number): void {
    this.framer.push(bytes, t);
  }
  flush(): void {
    this.framer.flush();
  }
  setOptions(o: FinderOptions): void {
    this.framer.setOptions(o);
  }
}

// ---- length-prefixed / self-delimiting frames --------------------------------------------------------

/**
 * What a protocol says about the bytes at the start of the buffer:
 * - `need-more`: this could be a frame but the header or the rest hasn't arrived yet;
 * - `garbage`: the first byte cannot start a frame;
 * - `frame`: a complete frame of `length` bytes is present (`crcOk` tells whether its checksums hold).
 */
export type Probe =
  { kind: 'need-more' } | { kind: 'garbage' } | { kind: 'frame'; length: number; crcOk: boolean };

export interface LengthFinderConfig extends FinderConfig {
  /** Look at the start of the buffer. Must not throw (a throw is treated as garbage). */
  probe(buf: Uint8Array): Probe;
  /** A half-received frame is given up on after this long without new bytes. Default 200 ms. */
  idleMs?: number;
  /** A buffer that grows past this without completing a frame is given up on. Default 4096. */
  maxBytes?: number;
}

interface Mark {
  /** Index in the buffer where a chunk begins. */
  at: number;
  /** Its arrival time. */
  t: number;
}

/**
 * Finds frames that announce their own length (DNP3, BACnet MS/TP, PROFIBUS…): not by silence, so it
 * works however the adapter chops the stream. Bytes that start no frame are reported, together, as
 * one `crcOk: false` frame; a half-received frame that never completes is reported the same way
 * after `idleMs`. Nothing is dropped.
 */
export class LengthFinder implements FrameFinder {
  private buf: Uint8Array = new Uint8Array(0);
  private marks: Mark[] = [];
  private junk: number[] = [];
  private junkT = 0;
  private timer: unknown = null;
  private bus: BusSettings;
  private readonly timers: Timers;
  private readonly idleMs: number;
  private readonly maxBytes: number;

  constructor(private cfg: LengthFinderConfig) {
    this.bus = { ...cfg.bus };
    this.timers = cfg.timers ?? defaultTimers;
    this.idleMs = cfg.idleMs ?? 200;
    this.maxBytes = cfg.maxBytes ?? 4096;
  }

  setOptions(o: FinderOptions): void {
    if (o.bus) this.bus = { ...o.bus };
  }

  push(bytes: Uint8Array, t: number): void {
    if (bytes.length === 0) return;
    const joined = new Uint8Array(this.buf.length + bytes.length);
    joined.set(this.buf, 0);
    joined.set(bytes, this.buf.length);
    this.marks.push({ at: this.buf.length, t });
    this.buf = joined;
    this.scan();
    if (this.buf.length > this.maxBytes) this.giveUp();
    this.arm();
  }

  flush(): void {
    this.flushJunk();
    this.giveUp();
  }

  /** Arrival time of the byte at `index`: its chunk's time plus the wire time of the bytes before it in the chunk. */
  private timeOf(index: number): number {
    let m = this.marks[0];
    for (const k of this.marks) {
      if (k.at <= index) m = k;
      else break;
    }
    return m ? m.t + (index - m.at) * charTimeMs(this.bus) : 0;
  }

  private consume(n: number): void {
    const ct = charTimeMs(this.bus);
    let carry: Mark | null = null;
    const rest: Mark[] = [];
    for (const m of this.marks) {
      if (m.at <= n) carry = { at: 0, t: m.t + (n - m.at) * ct };
      else rest.push({ at: m.at - n, t: m.t });
    }
    this.marks = carry ? [carry, ...rest] : rest;
    this.buf = this.buf.slice(n);
  }

  private scan(): void {
    while (this.buf.length > 0) {
      let p: Probe;
      try {
        p = this.cfg.probe(this.buf);
      } catch {
        p = { kind: 'garbage' };
      }
      if (p.kind === 'garbage') {
        if (this.junk.length === 0) this.junkT = this.timeOf(0);
        this.junk.push(this.buf[0]!);
        this.consume(1);
        continue;
      }
      this.flushJunk();
      if (p.kind === 'need-more') break;
      const length = Math.max(1, Math.min(p.length, this.buf.length));
      this.cfg.onFrame({
        bytes: this.buf.slice(0, length),
        t: this.timeOf(0),
        crcOk: p.crcOk,
        split: false,
        joined: false,
      });
      this.consume(length);
    }
    if (this.buf.length === 0) this.flushJunk();
  }

  private flushJunk(): void {
    if (this.junk.length === 0) return;
    this.cfg.onFrame({
      bytes: Uint8Array.from(this.junk),
      t: this.junkT,
      crcOk: false,
      split: false,
      joined: false,
    });
    this.junk = [];
  }

  /** Report what is buffered as an unrecoverable frame. */
  private giveUp(): void {
    this.disarm();
    if (this.buf.length === 0) return;
    this.cfg.onFrame({
      bytes: this.buf,
      t: this.timeOf(0),
      crcOk: false,
      split: false,
      joined: false,
    });
    this.buf = new Uint8Array(0);
    this.marks = [];
  }

  private arm(): void {
    this.disarm();
    if (this.buf.length === 0) return;
    this.timer = this.timers.set(() => {
      this.timer = null;
      this.giveUp();
    }, this.idleMs);
  }

  private disarm(): void {
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
  }
}
