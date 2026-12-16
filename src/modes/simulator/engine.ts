import { GapFramer, type Timers } from '../../framing/gapFramer';
import { DelimiterFramer } from '../../framing/delimiterFramer';
import {
  ASCII_DELIMITERS,
  asciiToRtu,
  checkIntegrity as asciiCheck,
  parse as asciiParse,
  rtuToAscii,
} from '../../protocols/modbusAscii';
import { MbapFramer } from '../../framing/mbapFramer';
import { appendChecksum } from '../../crc';
import { parse as tcpParse, wrapMbap } from '../../protocols/modbusTcp';
import { hasValidCrc16Modbus } from '../../crc/crc16modbus';
import { modbusRtu } from '../../protocols/modbusRtu';
import { ModbusSlaveSim } from '../../transport/modbusSlaveSim';
import { charTimeMs, type BusSettings } from '../../transport/types';
import { RingBuffer } from '../../util/ring';

export type SimProtocol = 'rtu' | 'ascii' | 'tcp';

export type GeneratorKind = 'sine' | 'ramp' | 'counter' | 'random';
/** A register whose value is computed on every read instead of stored. */
export interface GeneratorSpec {
  table: 'holding' | 'input';
  addr: number;
  kind: GeneratorKind;
  min: number;
  max: number;
  /** Seconds for one cycle (sine, ramp) or one step (counter). */
  periodS: number;
}

export interface SimStats {
  /** Complete, well-formed frames seen. */
  received: number;
  answered: number;
  /** Of the answers, how many were exception responses. */
  exceptions: number;
  /** Writes executed for slave 0 (no answer is sent). */
  broadcasts: number;
  /** Frames not for us (another unit address). */
  otherUnit: number;
  /** Frames that failed the CRC / LRC check. */
  badChecksum: number;
  /** Our own answer coming back (adapters that echo). */
  echoes: number;
}

export const newSimStats = (): SimStats => ({
  received: 0,
  answered: 0,
  exceptions: 0,
  broadcasts: 0,
  otherUnit: 0,
  badChecksum: 0,
  echoes: 0,
});

export interface SimLogEntry {
  /** Wall-clock ms. */
  at: number;
  request: string;
  response: string;
}

export interface SimDeps {
  /** Transmit a frame (through the shared request queue). */
  send(bytes: Uint8Array): Promise<void>;
  now(): number;
  bus(): BusSettings;
  timers?: Timers;
  /** Called after anything user-visible changed. */
  onChange?(): void;
}

const defaultTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

/** Generated value for a spec at time `tSec`. */
export function generatorValue(g: GeneratorSpec, tSec: number): number {
  const span = g.max - g.min;
  const p = g.periodS > 0 ? g.periodS : 1;
  switch (g.kind) {
    case 'sine':
      return g.min + span / 2 + (span / 2) * Math.sin((2 * Math.PI * tSec) / p);
    case 'ramp':
      return g.min + span * ((tSec / p) % 1);
    case 'counter':
      return g.min + (Math.floor(tSec / p) % (Math.floor(span) + 1));
    default:
      return g.min + Math.random() * span;
  }
}

/**
 * A Modbus slave: collects the bytes it hears into frames, answers requests for its unit address
 * from an editable register memory, and reports what it did. RTU frames are found by silence,
 * ASCII frames by their `:` … CR LF markers, Modbus TCP messages by their MBAP length.
 */
export class SlaveSimulator {
  /** The register memory (4 tables × 65536). Edit it directly. */
  readonly mem: ModbusSlaveSim;
  readonly stats: SimStats = newSimStats();
  readonly log = new RingBuffer<SimLogEntry>(200);
  private unitId = 1;
  private protocol: SimProtocol = 'rtu';
  private rtuFramer: GapFramer;
  private asciiFramer: DelimiterFramer;
  private tcpFramer: MbapFramer;
  private replyChain: Promise<void> = Promise.resolve();
  private lastSent: { bytes: Uint8Array; at: number } | null = null;
  private timers: Timers;
  private running = false;

  constructor(private deps: SimDeps) {
    this.timers = deps.timers ?? defaultTimers;
    this.mem = new ModbusSlaveSim({ unitId: 1, demoData: false, now: () => deps.now() });
    this.rtuFramer = new GapFramer({
      bus: deps.bus(),
      timers: deps.timers,
      onFrame: (f) => this.onRtuFrame(f.bytes),
    });
    this.asciiFramer = new DelimiterFramer({
      ...ASCII_DELIMITERS,
      onFrame: (f) => this.onAsciiFrame(f),
    });
    this.tcpFramer = new MbapFramer({
      onFrame: (f) => this.onTcpFrame(f),
      onBad: () => {
        this.stats.badChecksum++;
        this.deps.onChange?.();
      },
    });
  }

  get unit(): number {
    return this.unitId;
  }
  get mode(): SimProtocol {
    return this.protocol;
  }
  get isRunning(): boolean {
    return this.running;
  }

  setUnit(id: number): void {
    this.unitId = Math.max(1, Math.min(247, Math.floor(id)));
    this.mem.unitId = this.unitId;
  }
  setProtocol(p: SimProtocol): void {
    if (p === this.protocol) return;
    this.protocol = p;
    this.rtuFramer.reset();
    this.asciiFramer.reset();
    this.tcpFramer.reset();
  }

  /** Replace the generated registers. */
  setGenerators(specs: readonly GeneratorSpec[]): void {
    this.mem.holdingGenerators.clear();
    this.mem.inputGenerators.clear();
    for (const g of specs) {
      const map = g.table === 'holding' ? this.mem.holdingGenerators : this.mem.inputGenerators;
      map.set(g.addr, () => generatorValue(g, this.deps.now() / 1000));
    }
  }

  start(): void {
    this.running = true;
    this.rtuFramer.reset();
    this.asciiFramer.reset();
    this.tcpFramer.reset();
    this.lastSent = null;
  }

  stop(): void {
    this.running = false;
    this.rtuFramer.reset();
    this.asciiFramer.reset();
    this.tcpFramer.reset();
  }

  resetStats(): void {
    Object.assign(this.stats, newSimStats());
    this.log.clear();
    this.deps.onChange?.();
  }

  /** Feed received bytes (`t` is their arrival time, in the `performance.now()` domain). */
  push(bytes: Uint8Array, t: number): void {
    if (!this.running) return;
    this.rtuFramer.setOptions({ bus: this.deps.bus() });
    if (this.protocol === 'rtu') this.rtuFramer.push(bytes, t);
    else if (this.protocol === 'tcp') this.tcpFramer.push(bytes);
    else this.asciiFramer.push(bytes);
  }

  // ---- frames ----------------------------------------------------------------------------------

  private isEcho(frame: Uint8Array): boolean {
    const l = this.lastSent;
    if (!l || this.deps.now() - l.at > 3000) return false;
    return l.bytes.length === frame.length && l.bytes.every((b, i) => b === frame[i]);
  }

  private onRtuFrame(frame: Uint8Array): void {
    if (!this.running || frame.length < 4) return;
    if (this.isEcho(frame)) {
      this.stats.echoes++;
      return this.deps.onChange?.();
    }
    if (!hasValidCrc16Modbus(frame)) {
      this.stats.badChecksum++;
      return this.deps.onChange?.();
    }
    const req = modbusRtu.parse(frame, { direction: 'request' });
    this.handle(frame, req.summary, (rtuResponse) => rtuResponse);
  }

  private onAsciiFrame(frame: Uint8Array): void {
    if (!this.running) return;
    if (this.isEcho(frame)) {
      this.stats.echoes++;
      return this.deps.onChange?.();
    }
    if (!asciiCheck(frame)) {
      this.stats.badChecksum++;
      return this.deps.onChange?.();
    }
    const rtu = asciiToRtu(frame)!;
    this.handle(rtu, asciiParse(frame, { direction: 'request' }).summary, rtuToAscii);
  }

  private onTcpFrame(frame: Uint8Array): void {
    if (!this.running) return;
    const parsed = tcpParse(frame, { direction: 'request' });
    if (frame.length < 8 || !parsed.integrityOk) {
      this.stats.badChecksum++;
      return this.deps.onChange?.();
    }
    const rtu = appendChecksum(frame.subarray(6), 'crc16-modbus');
    // the answer carries the request's transaction id; the MBAP header replaces the CRC
    this.handle(rtu, parsed.summary, (res) =>
      wrapMbap((frame[0]! << 8) | frame[1]!, res.subarray(0, res.length - 2)),
    );
  }

  /** `rtu` is a CRC-valid request in RTU form; `encode` turns the RTU response into the line coding in use. */
  private handle(
    rtu: Uint8Array,
    summary: string,
    encode: (rtuResponse: Uint8Array) => Uint8Array,
  ): void {
    this.stats.received++;
    const unit = rtu[0]!;
    if (unit !== 0 && unit !== this.unitId) {
      this.stats.otherUnit++;
      return this.deps.onChange?.();
    }
    const res = this.mem.handle(rtu);
    if (!res) {
      // a broadcast: executed, never answered
      if (unit === 0) this.stats.broadcasts++;
      this.log.push({
        at: performance.timeOrigin + this.deps.now(),
        request: summary,
        response: unit === 0 ? '(broadcast: no answer)' : '(no answer)',
      });
      return this.deps.onChange?.();
    }
    const reply = encode(res);
    const isException = (res[1]! & 0x80) !== 0;
    // Wait at least 3.5 character times (and 2 ms) so the master has switched to receiving, then
    // send replies one at a time in the order the requests arrived.
    const wait = this.protocol === 'tcp' ? 0 : Math.max(2, 3.5 * charTimeMs(this.deps.bus()));
    this.replyChain = this.replyChain.then(
      () =>
        new Promise<void>((resolve) => {
          this.timers.set(() => {
            if (!this.running) return resolve();
            this.deps
              .send(reply)
              .then(() => {
                this.lastSent = { bytes: reply, at: this.deps.now() };
                this.stats.answered++;
                if (isException) this.stats.exceptions++;
                const r =
                  this.protocol === 'ascii'
                    ? asciiParse(reply, { direction: 'response' })
                    : this.protocol === 'tcp'
                      ? tcpParse(reply, { direction: 'response' })
                      : modbusRtu.parse(reply, { direction: 'response' });
                this.log.push({
                  at: performance.timeOrigin + this.deps.now(),
                  request: summary,
                  response: r.summary,
                });
              })
              .catch((e: unknown) => {
                this.log.push({
                  at: performance.timeOrigin + this.deps.now(),
                  request: summary,
                  response: `send failed: ${e instanceof Error ? e.message : String(e)}`,
                });
              })
              .finally(() => {
                this.deps.onChange?.();
                resolve();
              });
          }, wait);
        }),
    );
  }
}

/** Fill the memory with a recognisable pattern: holding[i] = i, input[i] = 1000 + i, alternating bits. */
export function loadDemoData(mem: ModbusSlaveSim, upTo = 200): void {
  for (let i = 0; i < upTo; i++) {
    mem.holding[i] = i;
    mem.input[i] = 1000 + i;
    mem.coils[i] = i % 2;
    mem.discrete[i] = i % 3 === 0 ? 1 : 0;
  }
}
