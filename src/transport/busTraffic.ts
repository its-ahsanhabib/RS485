import { appendChecksum } from '../crc';
import { ModbusSlaveSim } from './modbusSlaveSim';
import { parseHex } from '../util/hex';

export interface BusTrafficOptions {
  /** Called with each chunk as a USB adapter would deliver it. */
  emit: (bytes: Uint8Array) => void;
  /** Time between the start of one request and the next. */
  periodMs?: number;
  /** Slave think time before it answers. */
  responseDelayMs?: number;
  /** Every Nth exchange arrives as ONE chunk (adapter latency merges request and response). 0 = never. */
  mergeEvery?: number;
  /** Every Nth response has a corrupted CRC. 0 = never. */
  corruptEvery?: number;
  /** Every Nth request gets no response. 0 = never. */
  dropEvery?: number;
  now?: () => number;
  schedule?: (fn: () => void, ms: number) => unknown;
  cancel?: (id: unknown) => void;
}

/** Requests of the scripted conversation, in order, repeated forever. */
export const TRAFFIC_SCRIPT: readonly string[] = [
  '01 03 00 00 00 0A', // read 10 holding registers
  '01 04 00 00 00 02', // read 2 input registers
  '02 03 00 10 00 04', // another slave
  '01 06 00 05 01 23', // write single register (response == request)
  '01 03 FF FF 00 02', // illegal data address -> exception 02
  '01 10 00 10 00 02 04 00 0A 01 02', // write multiple registers
  '01 01 00 00 00 08', // read coils
  '02 04 00 00 00 01',
];

/**
 * A scripted bus conversation for the Demo "bus traffic" port, so the sniffer can be tried
 * without hardware. Between the virtual master and two slave simulators it produces
 * realistic chunking: frames split in two, request+response merged into one chunk, responses
 * with a bad CRC, and requests nobody answers.
 */
export class BusTraffic {
  private slaves: Map<number, ModbusSlaveSim>;
  private i = 0;
  private timers = new Set<unknown>();
  private running = false;
  private readonly o: Required<Omit<BusTrafficOptions, 'now' | 'schedule' | 'cancel'>> &
    Pick<BusTrafficOptions, 'schedule' | 'cancel'>;
  private readonly schedule: (fn: () => void, ms: number) => unknown;
  private readonly cancel: (id: unknown) => void;

  constructor(opts: BusTrafficOptions) {
    const now = opts.now ?? (() => performance.now());
    this.slaves = new Map([
      [1, new ModbusSlaveSim({ unitId: 1, now })],
      [2, new ModbusSlaveSim({ unitId: 2, now })],
    ]);
    this.o = {
      emit: opts.emit,
      periodMs: opts.periodMs ?? 200,
      responseDelayMs: opts.responseDelayMs ?? 6,
      mergeEvery: opts.mergeEvery ?? 7,
      corruptEvery: opts.corruptEvery ?? 11,
      dropEvery: opts.dropEvery ?? 13,
    };
    this.schedule = opts.schedule ?? ((fn, ms) => setTimeout(fn, ms));
    this.cancel = opts.cancel ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.after(this.o.periodMs, () => this.exchange());
  }

  stop(): void {
    this.running = false;
    for (const t of this.timers) this.cancel(t);
    this.timers.clear();
  }

  private after(ms: number, fn: () => void): void {
    const id = this.schedule(() => {
      this.timers.delete(id);
      if (this.running) fn();
    }, ms);
    this.timers.add(id);
  }

  private exchange(): void {
    const k = ++this.i;
    const every = (n: number) => n > 0 && k % n === 0;
    const req = appendChecksum(
      parseHex(TRAFFIC_SCRIPT[(k - 1) % TRAFFIC_SCRIPT.length]!).bytes,
      'crc16-modbus',
    );
    let res = this.slaves.get(req[0]!)?.handle(req) ?? null;
    if (res && every(this.o.dropEvery)) res = null;
    if (res && every(this.o.corruptEvery)) {
      res = res.slice();
      res[res.length - 1] = ~res[res.length - 1]! & 0xff;
    }

    if (res && every(this.o.mergeEvery)) {
      const merged = new Uint8Array(req.length + res.length);
      merged.set(req, 0);
      merged.set(res, req.length);
      this.after(this.o.responseDelayMs + 10, () => this.o.emit(merged)); // delivered late, as one blob
    } else {
      this.deliver(req, k % 3 === 0);
      if (res) {
        const r = res;
        this.after(this.o.responseDelayMs, () => this.deliver(r, k % 4 === 0));
      }
    }
    this.after(this.o.periodMs, () => this.exchange());
  }

  /** Emit a frame whole, or as two chunks a millisecond apart. */
  private deliver(bytes: Uint8Array, splitInTwo: boolean): void {
    if (!splitInTwo || bytes.length < 4) return this.o.emit(bytes);
    const cut = Math.max(1, Math.floor(bytes.length / 2));
    this.o.emit(bytes.slice(0, cut));
    this.after(1, () => this.o.emit(bytes.slice(cut)));
  }
}
