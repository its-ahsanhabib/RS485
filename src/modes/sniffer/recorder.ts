import type { CaptureFrame } from '../../store/types';
import type { Timers } from '../../framing/gapFramer';
import type { SniffFrame } from './pipeline';

export const BATCH_FRAMES = 200;
export const BATCH_INTERVAL_MS = 1000;

/** The capture-file form of a sniffed frame. Only responses carry a pair id (`f-<request index>`). */
export function toCaptureFrame(
  f: SniffFrame,
  decoded: Record<string, unknown> | null,
  /** The `protocol` written on the frame (the sniffer protocol's `captureProtocolId`). */
  protocol = 'modbus-rtu',
): CaptureFrame {
  return {
    t: Math.round(f.t * 1000) / 1000,
    dir: 'bus',
    hex: f.hex,
    crcOk: f.crcOk,
    protocol,
    kind: f.kind,
    ...(f.pairN !== null ? { pairId: `f-${f.pairN}` } : {}),
    ...(decoded ? { decoded } : {}),
  };
}

export interface RecorderOptions {
  /** Persist a batch. Called one at a time, in order. */
  write: (frames: CaptureFrame[]) => Promise<void>;
  batchSize?: number;
  intervalMs?: number;
  onError?: (e: Error) => void;
  timers?: Timers;
}

/**
 * Collects frames and writes them in batches (every `batchSize` frames or `intervalMs`, whichever
 * comes first), never once per frame. Writes are serialised so order is preserved.
 */
export class CaptureRecorder {
  private buf: CaptureFrame[] = [];
  private chain: Promise<void> = Promise.resolve();
  private timer: unknown = null;
  private failed = false;
  private total = 0;
  private writes = 0;
  private readonly batchSize: number;
  private readonly intervalMs: number;
  private readonly timers: Timers;

  constructor(private opts: RecorderOptions) {
    this.batchSize = opts.batchSize ?? BATCH_FRAMES;
    this.intervalMs = opts.intervalMs ?? BATCH_INTERVAL_MS;
    this.timers = opts.timers ?? {
      set: (fn, ms) => setTimeout(fn, ms),
      clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
    };
  }

  /** Frames accepted so far. */
  get count(): number {
    return this.total;
  }
  /** Number of batches handed to `write`. */
  get batches(): number {
    return this.writes;
  }
  get hasFailed(): boolean {
    return this.failed;
  }

  add(frame: CaptureFrame): void {
    if (this.failed) return;
    this.buf.push(frame);
    this.total++;
    if (this.buf.length >= this.batchSize) void this.flush();
    else if (this.timer === null) {
      this.timer = this.timers.set(() => {
        this.timer = null;
        void this.flush();
      }, this.intervalMs);
    }
  }

  /** Write what is buffered; resolves when everything so far is stored. */
  flush(): Promise<void> {
    if (this.timer !== null) {
      this.timers.clear(this.timer);
      this.timer = null;
    }
    if (this.buf.length > 0 && !this.failed) {
      const batch = this.buf;
      this.buf = [];
      this.writes++;
      this.chain = this.chain.then(async () => {
        if (this.failed) return;
        try {
          await this.opts.write(batch);
        } catch (e) {
          this.failed = true;
          this.opts.onError?.(e instanceof Error ? e : new Error(String(e)));
        }
      });
    }
    return this.chain;
  }
}
