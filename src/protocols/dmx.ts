import type { BusSettings } from '../transport/types';

/** DMX512 line settings: 250 kbaud, 8 data bits, no parity, 2 stop bits. */
export const DMX_BUS: Readonly<BusSettings> = Object.freeze({
  baudRate: 250_000,
  dataBits: 8,
  parity: 'none',
  stopBits: 2,
  interFrameMs: null,
});

export const DMX_CHANNELS = 512;
/** One character on the wire: start + 8 data + 2 stop bits at 250 kbaud. */
export const DMX_CHAR_MS = (11 / 250_000) * 1000; // 0.044 ms
/** Default BREAK length. The standard asks for ≥ 88 µs; browsers can't time less than ~1 ms anyway. */
export const DEFAULT_BREAK_MS = 1;

/** How the BREAK is made. `signal`: hold the line low with the control signals. `baud`: send a 0x00 at a low baud rate. */
export type BreakMethod = 'signal' | 'baud';

/** A 0x00 byte (8N1) at this baud rate holds the line low for start + 8 bits ≈ 100 µs, then 1 stop bit of mark (≈ 11 µs MAB). */
export const BAUD_BREAK_BAUD = 90_000;
/** Closing and reopening the port for each packet is slow; stay well below what the line could carry. */
export const BAUD_BREAK_MAX_HZ = 20;

/** Line settings and low time for the baud-rate BREAK. */
export function baudBreakSettings(breakUs = 100): { bus: BusSettings; lowUs: number } {
  const baud = Math.max(9_600, Math.min(115_200, Math.round((9 / breakUs) * 1_000_000)));
  return { bus: { ...DMX_BUS, baudRate: baud, stopBits: 1 }, lowUs: (9 / baud) * 1_000_000 };
}

export const isDmxBus = (bus: BusSettings): boolean =>
  bus.baudRate === DMX_BUS.baudRate &&
  bus.dataBits === 8 &&
  bus.parity === 'none' &&
  bus.stopBits === 2;

/** Start code 0x00 followed by `slots` channel values (1–512). */
export function buildDmxFrame(values: ArrayLike<number>, slots: number): Uint8Array {
  const n = Math.max(1, Math.min(DMX_CHANNELS, Math.floor(slots)));
  const out = new Uint8Array(1 + n);
  for (let i = 0; i < n; i++) out[1 + i] = (values[i] ?? 0) & 0xff;
  return out;
}

/** Time one packet occupies the line: BREAK, mark-after-break (≈ one character), start code and slots. */
export function frameTimeMs(slots: number, breakMs = DEFAULT_BREAK_MS): number {
  return breakMs + DMX_CHAR_MS + (1 + slots) * DMX_CHAR_MS;
}

/** Fastest refresh rate the line allows for this many slots. */
export function maxRefreshHz(
  slots: number,
  breakMs = DEFAULT_BREAK_MS,
  method: BreakMethod = 'signal',
): number {
  const line = 1000 / frameTimeMs(slots, breakMs);
  return method === 'baud' ? Math.min(line, BAUD_BREAK_MAX_HZ) : line;
}

export interface DmxDeps {
  /** Hold the line in BREAK for `ms`. */
  sendBreak(ms: number): Promise<void>;
  send(bytes: Uint8Array): Promise<void>;
  /**
   * Send BREAK and the packet as one unit (so nothing else can slip in between them). When absent
   * the sender calls `sendBreak` then `send`.
   */
  sendPacket?(breakMs: number, frame: Uint8Array, method: BreakMethod): Promise<void>;
  now(): number;
  /** Resolves after `ms`; must resolve (not reject) when `signal` aborts. */
  sleep(ms: number, signal: AbortSignal): Promise<void>;
}

export interface DmxOptions {
  /** Slots sent per packet (1–512). Fewer slots allow a faster refresh. */
  slots: number;
  /** Requested refresh rate; capped to what the line allows. */
  hz: number;
  breakMs: number;
  /** Default `signal`. */
  breakMethod?: BreakMethod;
}

export interface DmxHandlers {
  onPacket?(count: number): void;
  /** Sending failed (port gone, transmit locked, BREAK unsupported). The sender has stopped. */
  onError?(message: string): void;
}

/**
 * Sends a DMX universe continuously: BREAK, then start code + slots, at the requested rate.
 * Values are read on every packet, so a slider moved between packets is in the next one.
 * Transmit-only: nothing is ever read.
 */
export class DmxSender {
  private abort = new AbortController();
  private loop: Promise<void> | null = null;
  private count = 0;
  opts: DmxOptions;

  constructor(
    private deps: DmxDeps,
    opts: DmxOptions,
    private values: () => ArrayLike<number>,
    private handlers: DmxHandlers = {},
  ) {
    this.opts = { ...opts };
  }

  get running(): boolean {
    return this.loop !== null;
  }
  get packets(): number {
    return this.count;
  }
  /** The rate actually used (the request, capped). */
  get effectiveHz(): number {
    return Math.min(
      Math.max(0.1, this.opts.hz),
      maxRefreshHz(this.opts.slots, this.opts.breakMs, this.opts.breakMethod),
    );
  }

  start(): void {
    if (this.loop) return;
    this.abort = new AbortController();
    this.loop = this.run().finally(() => {
      this.loop = null;
    });
  }

  async stop(): Promise<void> {
    this.abort.abort();
    await this.loop;
  }

  private async run(): Promise<void> {
    const { signal } = this.abort;
    while (!signal.aborted) {
      const t0 = this.deps.now();
      try {
        const frame = buildDmxFrame(this.values(), this.opts.slots);
        const method = this.opts.breakMethod ?? 'signal';
        if (this.deps.sendPacket) await this.deps.sendPacket(this.opts.breakMs, frame, method);
        else if (method === 'baud') throw new Error('The baud-rate BREAK is not available here');
        else {
          await this.deps.sendBreak(this.opts.breakMs);
          if (signal.aborted) return;
          await this.deps.send(frame);
        }
      } catch (e) {
        this.handlers.onError?.(e instanceof Error ? e.message : String(e));
        return;
      }
      this.count++;
      this.handlers.onPacket?.(this.count);
      const wait = 1000 / this.effectiveHz - (this.deps.now() - t0);
      await this.deps.sleep(Math.max(0, wait), signal);
    }
  }
}
