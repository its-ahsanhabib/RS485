import { GapFramer, type RawFrame, type Timers } from '../../framing/gapFramer';
import { MAX_RTU_FRAME, splitFrames, type SplitFrame } from '../../framing/crcSplitter';
import { FrameAnalyzer, type SniffKind } from './analyzer';
import { charTimeMs, type BusSettings } from '../../transport/types';
import { concatBytes, formatHex } from '../../util/hex';

/** One row of the frame table. Compact on purpose: the bytes are kept as a hex string. */
export interface SniffFrame {
  /** Sequence number, from 0 (also the frame's index in a saved capture). */
  n: number;
  /** Milliseconds since sniffing started. */
  t: number;
  /** Milliseconds since the previous frame started (null for the first). */
  dt: number | null;
  hex: string;
  len: number;
  crcOk: boolean;
  kind: SniffKind;
  slave: number | null;
  fc: number | null;
  summary: string;
  pairN: number | null;
  orphan: boolean;
  /** Cut out of a chunk that held several frames. */
  split: boolean;
  /** Put back together from fragments that arrived with a gap in between. */
  joined: boolean;
}

export interface PipelineOptions {
  bus: BusSettings;
  minGapMs?: number;
  slackMs?: number;
  /** `performance.now()` when sniffing started; frame times are relative to this. */
  t0: number;
  /** Called for every frame in order, with its decoded fields (for the capture). */
  onFrame: (frame: SniffFrame, decoded: Record<string, unknown> | null) => void;
  timers?: Timers;
}

/** A CRC-failed tail that may be the first part of a frame whose rest is still to come. */
interface Held {
  bytes: Uint8Array;
  tStart: number;
  tEnd: number;
}

/** Longest a fragment waits for its other half: covers adapter latency timers (FTDI default 16 ms). */
const MIN_JOIN_WINDOW_MS = 30;

/**
 * bytes → gap framer → CRC splitter → analyzer (request/response, pairing) → frames.
 * Pure and passive: it only consumes bytes.
 *
 * A frame that arrives in pieces with a pause longer than the gap in between (an adapter that
 * delivers in bursts, or timer jitter) fails its CRC twice, as two fragments. Rather than report
 * two errors, a CRC-failed tail is held for a short while; if the next chunk completes it into
 * valid frame(s), they are joined. Anything that can't be completed is reported as `crcOk: false`
 * after the wait, never dropped.
 */
export class SnifferPipeline {
  private framer: GapFramer;
  private analyzer = new FrameAnalyzer();
  private n = 0;
  private prevT: number | null = null;
  private bus: BusSettings;
  private held: Held | null = null;
  private holdTimer: unknown = null;
  private readonly timers: Timers;

  constructor(private opts: PipelineOptions) {
    this.bus = { ...opts.bus };
    this.timers = opts.timers ?? {
      set: (fn, ms) => setTimeout(fn, ms),
      clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
    };
    this.framer = new GapFramer({
      bus: opts.bus,
      minGapMs: opts.minGapMs,
      slackMs: opts.slackMs,
      timers: opts.timers,
      onFrame: (raw) => this.onRaw(raw),
    });
  }

  get thresholdMs(): number {
    return this.framer.thresholdMs;
  }
  /** Frames produced so far. */
  get count(): number {
    return this.n;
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
  setOptions(o: { bus?: BusSettings; minGapMs?: number; slackMs?: number }): void {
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
      this.emit(piece, t, joined);
    });
  }

  private emit(piece: SplitFrame, tAbs: number, joined: boolean): void {
    const t = Math.max(0, tAbs - this.opts.t0);
    const n = this.n++;
    const a = this.analyzer.analyze(n, piece.bytes, piece.crcOk);
    const frame: SniffFrame = {
      n,
      t,
      dt: this.prevT === null ? null : t - this.prevT,
      hex: formatHex(piece.bytes),
      len: piece.bytes.length,
      crcOk: piece.crcOk,
      kind: a.kind,
      slave: a.slave,
      fc: a.fc,
      summary: a.summary,
      pairN: a.pairN,
      orphan: a.orphan,
      split: piece.split,
      joined,
    };
    this.prevT = t;
    this.opts.onFrame(frame, a.fields);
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
    this.emit({ bytes: h.bytes, crcOk: false, split: false }, h.tStart, false);
  }
}
