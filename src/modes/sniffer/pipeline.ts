import type { Timers } from '../../framing/gapFramer';
import type { FoundFrame, FrameFinder } from '../../framing/frameFinder';
import type { SniffKind } from './analyzer';
import { modbusRtuSniffer, type SnifferAnalyzer, type SnifferProtocol } from './snifferProtocols';
import type { BusSettings } from '../../transport/types';
import { formatHex } from '../../util/hex';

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
  /** Which protocol to understand. Default: Modbus RTU. */
  protocol?: SnifferProtocol;
  bus: BusSettings;
  minGapMs?: number;
  slackMs?: number;
  /** `performance.now()` when sniffing started; frame times are relative to this. */
  t0: number;
  /** Called for every frame in order, with its decoded fields (for the capture). */
  onFrame: (frame: SniffFrame, decoded: Record<string, unknown> | null) => void;
  timers?: Timers;
}

/**
 * bytes → frame finder → analyzer (request/response, pairing) → frames, for one protocol. Pure and
 * passive: it only consumes bytes.
 */
export class SnifferPipeline {
  private finder: FrameFinder;
  private analyzer: SnifferAnalyzer;
  private n = 0;
  private prevT: number | null = null;

  constructor(private opts: PipelineOptions) {
    const protocol = opts.protocol ?? modbusRtuSniffer;
    this.analyzer = protocol.createAnalyzer();
    this.finder = protocol.createFinder({
      bus: opts.bus,
      minGapMs: opts.minGapMs,
      slackMs: opts.slackMs,
      timers: opts.timers,
      onFrame: (f) => this.onFound(f),
    });
  }

  /** Silence that separates frames, for protocols that find them that way (0 otherwise). */
  get thresholdMs(): number {
    return this.finder.thresholdMs ?? 0;
  }
  /** Frames produced so far. */
  get count(): number {
    return this.n;
  }

  push(bytes: Uint8Array, t: number): void {
    this.finder.push(bytes, t);
  }
  /** Deliver everything buffered. */
  flush(): void {
    this.finder.flush();
  }
  setOptions(o: { bus?: BusSettings; minGapMs?: number; slackMs?: number }): void {
    this.finder.setOptions(o);
  }

  private onFound(f: FoundFrame): void {
    const t = Math.max(0, f.t - this.opts.t0);
    const n = this.n++;
    const a = this.analyzer.analyze(n, f.bytes, f.crcOk);
    const frame: SniffFrame = {
      n,
      t,
      dt: this.prevT === null ? null : t - this.prevT,
      hex: formatHex(f.bytes),
      len: f.bytes.length,
      crcOk: f.crcOk,
      kind: a.kind,
      slave: a.slave,
      fc: a.fc,
      summary: a.summary,
      pairN: a.pairN,
      orphan: a.orphan,
      split: f.split,
      joined: f.joined,
    };
    this.prevT = t;
    this.opts.onFrame(frame, a.fields);
  }
}
