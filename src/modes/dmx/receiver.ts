import { DMX_CHANNELS } from '../../protocols/dmx';

export interface DmxPacket {
  /** When the BREAK that started it arrived. */
  t: number;
  startCode: number;
  /** Slot values after the start code, at most 512. */
  slots: Uint8Array;
  /** Time since the previous packet's BREAK. */
  intervalMs: number | null;
  /** More than 512 slots arrived; the rest were dropped. */
  overrun: boolean;
}

export interface DmxMonitorStats {
  packets: number;
  breaks: number;
  /** Bytes that arrived before the first BREAK, so their place in a packet is unknown. */
  orphanBytes: number;
  /** Packet rate averaged over the last 16 packets. */
  rateHz: number | null;
  lastSlots: number;
  lastStartCode: number | null;
  /** Packets whose start code was not 0x00 (RDM, text, manufacturer data). */
  nonZeroStart: number;
}

/**
 * Cuts a received byte stream into DMX packets using the BREAKs the port reports (Web Serial raises a
 * `BreakError`, which the transport passes on). A packet is delivered when the next BREAK arrives, or on
 * `flush`. Pure: feed it `breakSeen` and `push` in the order they happened. Adapter and driver dependent:
 * one that never reports a BREAK gives `breaks === 0`, and the caller should say so.
 */
export class DmxReceiver {
  private buf: number[] = [];
  private active = false;
  private t = 0;
  private lastT: number | null = null;
  private intervals: number[] = [];
  readonly stats: DmxMonitorStats = {
    packets: 0,
    breaks: 0,
    orphanBytes: 0,
    rateHz: null,
    lastSlots: 0,
    lastStartCode: null,
    nonZeroStart: 0,
  };

  constructor(private onPacket: (p: DmxPacket) => void) {}

  breakSeen(t: number): void {
    this.stats.breaks++;
    this.finish();
    this.active = true;
    this.t = t;
    this.buf = [];
  }

  push(bytes: Uint8Array): void {
    if (!this.active) {
      this.stats.orphanBytes += bytes.length;
      return;
    }
    for (const b of bytes) if (this.buf.length < DMX_CHANNELS + 2) this.buf.push(b);
    if (bytes.length && this.buf.length >= DMX_CHANNELS + 2) this.overrun = true;
  }
  private overrun = false;

  /** Deliver the packet in progress. */
  flush(): void {
    this.finish();
    this.active = false;
  }

  private finish(): void {
    if (!this.active || this.buf.length === 0) {
      this.buf = [];
      return;
    }
    const startCode = this.buf[0]!;
    const slots = Uint8Array.from(this.buf.slice(1, 1 + DMX_CHANNELS));
    const intervalMs = this.lastT === null ? null : this.t - this.lastT;
    this.lastT = this.t;
    if (intervalMs !== null && intervalMs > 0) {
      this.intervals.push(intervalMs);
      if (this.intervals.length > 16) this.intervals.shift();
      const mean = this.intervals.reduce((a, b) => a + b, 0) / this.intervals.length;
      this.stats.rateHz = 1000 / mean;
    }
    this.stats.packets++;
    this.stats.lastSlots = slots.length;
    this.stats.lastStartCode = startCode;
    if (startCode !== 0) this.stats.nonZeroStart++;
    const overrun = this.overrun;
    this.overrun = false;
    this.buf = [];
    this.onPacket({ t: this.t, startCode, slots, intervalMs, overrun });
  }
}
