import { MAX_RTU_FRAME, splitFrames, type SplitFrame } from './crcSplitter';
import { GapFramer, type RawFrame } from './gapFramer';
import type { FinderConfig, FinderOptions, FrameFinder, FoundFrame } from './frameFinder';
import { charTimeMs, type BusSettings } from '../transport/types';
import { concatBytes } from '../util/hex';
import type { Timers } from './gapFramer';

/** A CRC-failed tail that may be the first part of a frame whose rest is still to come. */
interface Held {
  bytes: Uint8Array;
  tStart: number;
  tEnd: number;
}

/** Longest a fragment waits for its other half: covers adapter latency timers (FTDI default 16 ms). */
const MIN_JOIN_WINDOW_MS = 30;

/**
 * Modbus RTU framing: silence ends a frame (`GapFramer`); a chunk that holds several frames is cut
 * apart by its CRCs (`splitFrames`); a frame that arrived in pieces with a pause longer than the gap
 * in between fails its CRC twice, so a CRC-failed tail is held for a short while and joined with
 * what follows if that completes valid frames. Whatever can't be completed is reported as
 * `crcOk: false` after the wait, never dropped.
 */
export class ModbusRtuFinder implements FrameFinder {
  private framer: GapFramer;
  private bus: BusSettings;
  private held: Held | null = null;
  private holdTimer: unknown = null;
  private readonly timers: Timers;

  constructor(private cfg: FinderConfig) {
    this.bus = { ...cfg.bus };
    this.timers = cfg.timers ?? {
      set: (fn, ms) => setTimeout(fn, ms),
      clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
    };
    this.framer = new GapFramer({
      bus: cfg.bus,
      minGapMs: cfg.minGapMs,
      slackMs: cfg.slackMs,
      timers: cfg.timers,
      onFrame: (raw) => this.onRaw(raw),
    });
  }

  get thresholdMs(): number {
    return this.framer.thresholdMs;
  }
  private get joinWindowMs(): number {
    return Math.max(MIN_JOIN_WINDOW_MS, 4 * this.framer.thresholdMs);
  }

  push(bytes: Uint8Array, t: number): void {
    this.framer.push(bytes, t);
  }

  /** Deliver everything buffered, including a held fragment. */
  flush(): void {
    this.framer.flush();
    this.flushHeld();
  }

  setOptions(o: FinderOptions): void {
    if (o.bus) this.bus = { ...o.bus };
    this.framer.setOptions(o);
  }

  private onRaw(raw: RawFrame): void {
    const own = splitFrames(raw.bytes);
    if (this.held) {
      const h = this.held;
      if (
        raw.tStart - h.tEnd <= this.joinWindowMs &&
        h.bytes.length + raw.bytes.length <= 2 * MAX_RTU_FRAME
      ) {
        const cand = concatBytes(h.bytes, raw.bytes);
        const pieces = splitFrames(cand);
        if (this.coversHeld(pieces, h.bytes.length)) {
          this.clearHeld();
          this.emitPieces(pieces, h.tStart, raw.tEnd, h.bytes.length);
          return;
        }
        // another fragment of the same frame: keep collecting (a frame that stands alone is not one)
        if (!own.some((p) => p.crcOk)) {
          this.hold({ bytes: cand, tStart: h.tStart, tEnd: raw.tEnd });
          return;
        }
      }
      this.flushHeld();
    }
    this.emitPieces(own, raw.tStart, raw.tEnd, 0);
  }

  /** Every piece that overlaps the held bytes is a valid frame. */
  private coversHeld(pieces: SplitFrame[], heldLen: number): boolean {
    let off = 0;
    for (const p of pieces) {
      if (off < heldLen && !p.crcOk) return false;
      off += p.bytes.length;
    }
    return pieces.length > 0;
  }

  private emitPieces(pieces: SplitFrame[], tStart: number, tEnd: number, heldLen: number): void {
    const ct = charTimeMs(this.bus);
    let offset = 0;
    pieces.forEach((piece, idx) => {
      const start = offset;
      offset += piece.bytes.length;
      const t = tStart + start * ct; // pieces of one chunk are consecutive on the wire
      const isLast = idx === pieces.length - 1;
      if (isLast && !piece.crcOk && piece.bytes.length < MAX_RTU_FRAME) {
        this.hold({ bytes: piece.bytes, tStart: t, tEnd }); // maybe the first half of a frame
        return;
      }
      const joined = heldLen > 0 && start < heldLen && offset > heldLen;
      this.emit({ bytes: piece.bytes, t, crcOk: piece.crcOk, split: piece.split, joined });
    });
  }

  private emit(f: FoundFrame): void {
    this.cfg.onFrame(f);
  }

  private hold(h: Held): void {
    this.held = h;
    if (this.holdTimer !== null) this.timers.clear(this.holdTimer);
    this.holdTimer = this.timers.set(() => {
      this.holdTimer = null;
      this.flushHeld();
    }, Math.ceil(this.joinWindowMs));
  }

  private clearHeld(): void {
    this.held = null;
    if (this.holdTimer !== null) this.timers.clear(this.holdTimer);
    this.holdTimer = null;
  }

  /** Give up waiting: report the held bytes as an unrecoverable frame. */
  private flushHeld(): void {
    const h = this.held;
    if (!h) return;
    this.clearHeld();
    this.emit({ bytes: h.bytes, t: h.tStart, crcOk: false, split: false, joined: false });
  }
}
