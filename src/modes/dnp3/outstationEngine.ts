import { dnp3 } from '../../protocols/dnp3';
import { probeLinkFrame } from '../../protocols/dnp3/link';
import { Dnp3Outstation, type OutstationOptions } from '../../transport/dnp3Outstation';
import { RingBuffer } from '../../util/ring';
import { generatorValue, type GeneratorKind } from '../simulator/engine';

/** A point whose value is computed over time instead of being typed in. */
export interface Dnp3Generator {
  kind: 'analog' | 'counter';
  index: number;
  shape: GeneratorKind;
  min: number;
  max: number;
  /** Seconds for one cycle (sine, ramp) or one step (counter). */
  periodS: number;
}

export interface Dnp3SimStats {
  /** Complete link frames heard. */
  frames: number;
  /** Frames we answered. */
  answered: number;
  /** For another address, or not from a master (our own echo). */
  ignored: number;
  badCrc: number;
}

export interface Dnp3SimLogEntry {
  at: number;
  request: string;
  response: string;
}

export interface Dnp3SimDeps {
  /** Transmit bytes (through the shared request queue). */
  send(bytes: Uint8Array): Promise<void>;
  now(): number;
  onChange?(): void;
  /** How often generators are evaluated. Default 250 ms. */
  tickMs?: number;
}

/** Silence after which a half-received frame is forgotten. */
const STALE_MS = 500;

/**
 * An outstation on the bus: finds the link frames a master sends (by their length field), has the
 * `Dnp3Outstation` database answer them, and transmits the replies. Generators move analog and counter
 * points over time, which produces events like a real field device.
 */
export class Dnp3OutstationSim {
  outstation: Dnp3Outstation;
  readonly stats: Dnp3SimStats = { frames: 0, answered: 0, ignored: 0, badCrc: 0 };
  readonly log = new RingBuffer<Dnp3SimLogEntry>(200);
  private generators: Dnp3Generator[] = [];
  private buf: Uint8Array = new Uint8Array(0);
  private lastPush = 0;
  private chain: Promise<void> = Promise.resolve();
  private timer: ReturnType<typeof setInterval> | null = null;
  private t0 = 0;
  private running = false;

  constructor(
    private deps: Dnp3SimDeps,
    opts: OutstationOptions = {},
  ) {
    this.outstation = new Dnp3Outstation(opts);
  }

  get isRunning(): boolean {
    return this.running;
  }

  /** Replace the database (new address or table sizes). Values are not carried over. */
  configure(opts: OutstationOptions): void {
    this.outstation = new Dnp3Outstation(opts);
    this.deps.onChange?.();
  }

  setGenerators(list: Dnp3Generator[]): void {
    this.generators = list.map((g) => ({ ...g }));
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.buf = new Uint8Array(0);
    this.t0 = this.deps.now();
    this.timer = setInterval(() => this.tick(), this.deps.tickMs ?? 250);
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Evaluate the generators once (also called by a timer while running). */
  tick(): void {
    const t = (this.deps.now() - this.t0) / 1000;
    for (const g of this.generators) {
      const v = generatorValue({ table: 'holding', addr: 0, ...g, kind: g.shape }, t);
      if (g.kind === 'analog') this.outstation.setAnalog(g.index, v);
      else this.outstation.setCounter(g.index, v);
    }
    if (this.generators.length) this.deps.onChange?.();
  }

  /** Bytes received from the bus. */
  push(bytes: Uint8Array, at = this.deps.now()): void {
    if (!this.running) return;
    if (this.buf.length && at - this.lastPush > STALE_MS) this.buf = new Uint8Array(0);
    this.lastPush = at;
    const joined = new Uint8Array(this.buf.length + bytes.length);
    joined.set(this.buf);
    joined.set(bytes, this.buf.length);
    this.buf = joined;
    for (;;) {
      if (this.buf.length === 0) return;
      const pr = probeLinkFrame(this.buf);
      if (pr.kind === 'need-more') return;
      if (pr.kind === 'garbage') {
        this.buf = this.buf.subarray(1);
        continue;
      }
      const frame = this.buf.slice(0, pr.length);
      this.buf = this.buf.subarray(pr.length);
      this.stats.frames++;
      if (!pr.crcOk) {
        this.stats.badCrc++;
        continue;
      }
      this.answer(frame);
    }
  }

  private answer(frame: Uint8Array): void {
    const reply = this.outstation.handle(frame);
    if (!reply) {
      this.stats.ignored++;
      this.deps.onChange?.();
      return;
    }
    this.stats.answered++;
    this.log.push({
      at: Date.now(),
      request: dnp3.parse(frame).summary,
      response: dnp3.parse(reply.slice(0, replyLength(reply))).summary,
    });
    this.chain = this.chain
      .then(() => this.deps.send(reply))
      .catch(() => undefined)
      .then(() => this.deps.onChange?.());
  }
}

/** Length of the first link frame of `b` (replies may hold several). */
function replyLength(b: Uint8Array): number {
  const pr = probeLinkFrame(b);
  return pr.kind === 'frame' ? pr.length : b.length;
}
