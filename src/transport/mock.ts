import { Emitter } from '../util/emitter';
import { ModbusSlaveSim } from './modbusSlaveSim';
import { ProfibusSlave } from './profibusSlave';
import { dnp3 } from '../protocols/dnp3';
import { parseFragment, parseSegment } from '../protocols/dnp3/application';
import { parseLinkFrame } from '../protocols/dnp3/link';
import { BacnetNode } from './bacnetNode';
import { BacnetIpNode } from './bacnetIpNode';
import { Dnp3Outstation } from './dnp3Outstation';
import { BusTraffic, DemoMaster, type BusTrafficOptions } from './busTraffic';
import {
  ASCII_DELIMITERS,
  asciiToRtu,
  checkIntegrity as asciiCheck,
  rtuToAscii,
} from '../protocols/modbusAscii';
import { DelimiterFramer } from '../framing/delimiterFramer';
import { MbapFramer } from '../framing/mbapFramer';
import { appendChecksum } from '../crc';
import { wrapMbap } from '../protocols/modbusTcp';
import type { RxChunk, Transport, TransportCloseInfo } from './transport';
import type { BusSettings } from './types';

export type MockMode =
  | 'loopback'
  | 'modbus'
  | 'modbus-ascii'
  | 'modbus-tcp'
  | 'bus'
  | 'master'
  | 'dnp3'
  | 'dnp3-master'
  | 'bacnet'
  | 'bacnet-ip'
  | 'profibus'
  | 'dmx';

export interface MockOptions {
  mode?: MockMode;
  /** Delay before response bytes appear. */
  latencyMs?: number;
  /** Split responses into chunks of this many bytes (simulates a slow USB adapter). */
  chunkSize?: number | null;
  slave?: ModbusSlaveSim;
  now?: () => number;
  /** Settings for the `bus` mode's scripted conversation. */
  traffic?: Partial<Omit<BusTrafficOptions, 'emit'>>;
}

/**
 * In-memory fake port for tests and the Demo port.
 * - `loopback`: every written byte comes straight back.
 * - `modbus`: a scripted Modbus RTU slave answers requests.
 * - `modbus-ascii`: the same slave, speaking Modbus ASCII (`:` … LRC CR LF).
 * - `modbus-tcp`: the same slave, speaking Modbus TCP (a 7-byte MBAP header, no CRC).
 * - `dnp3`: a DNP3 outstation (address 10) answers polls.
 * - `bacnet`: an experimental MS/TP node (MAC 5, device 1001) answers polls and ReadProperty.
 * - `bacnet-ip`: two BACnet/IP devices (1001 and 1002) answer Who-Is and ReadProperty; datagrams carry the bridge's 6-byte peer address.
 * - `profibus`: a PROFIBUS DP slave (address 3) that walks diagnosis, parameters, configuration and data exchange.
 * - `dmx`: a DMX512 source: 25 packets a second of 24 slots, each announced by a BreakError (for the receive monitor).
 * - `dnp3-master`: a DNP3 master (address 1) polls outstation 10: events every second, integrity every 8 s, and it
 *   CONFIRMs what you answer, for trying the Outstation page.
 * - `master`: a pretend master polls whoever listens (to try the Simulator); what we write is recorded.
 * - `bus`: a master and two slaves talk to each other on their own (for trying the Sniffer).
 */
export class MockTransport implements Transport {
  readonly kind = 'mock' as const;
  readonly mode: MockMode;
  readonly slave: ModbusSlaveSim;
  /** Everything written, one entry per write call. */
  readonly written: Uint8Array[] = [];
  /** Break durations requested. */
  readonly breaks: number[] = [];
  bus: BusSettings | null = null;
  /** Settings passed to `reconfigure`, in order. */
  readonly reconfigs: BusSettings[] = [];
  /** Everything that happened to the line, in order: `break`, `write`, `reconfigure` (for ordering tests). */
  readonly log: Array<{
    op: 'break' | 'write' | 'reconfigure';
    ms?: number;
    bus?: BusSettings;
    bytes?: Uint8Array;
  }> = [];

  private dataE = new Emitter<RxChunk>();
  private closeE = new Emitter<TransportCloseInfo>();
  private errorE = new Emitter<Error>();
  private opened = false;
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private latencyMs: number;
  private chunkSize: number | null;
  private now: () => number;
  private traffic: BusTraffic | null = null;
  private master: DemoMaster | null = null;
  private trafficOpts: MockOptions['traffic'];
  private asciiFramer: DelimiterFramer | null = null;
  private tcpFramer: MbapFramer | null = null;
  private readonly outstation = new Dnp3Outstation({ demo: true });
  private readonly bacnet = new BacnetNode();
  private readonly bacnetIp = new BacnetIpNode();
  private readonly profibus = new ProfibusSlave();
  private dmxTimer: ReturnType<typeof setInterval> | null = null;
  private dnp3Timers: Array<ReturnType<typeof setInterval>> = [];

  constructor(opts: MockOptions = {}) {
    this.mode = opts.mode ?? 'loopback';
    this.latencyMs = opts.latencyMs ?? 2;
    this.chunkSize = opts.chunkSize ?? null;
    this.now = opts.now ?? (() => performance.now());
    this.trafficOpts = opts.traffic;
    this.slave = opts.slave ?? new ModbusSlaveSim({ now: this.now });
  }

  get label(): string {
    return this.mode === 'loopback'
      ? 'Demo (loopback)'
      : this.mode === 'modbus'
        ? 'Demo (Modbus slave)'
        : this.mode === 'modbus-ascii'
          ? 'Demo (Modbus ASCII slave)'
          : this.mode === 'modbus-tcp'
            ? 'Demo (Modbus TCP slave)'
            : this.mode === 'dnp3'
              ? 'Demo (DNP3 outstation)'
              : this.mode === 'bacnet-ip'
                ? 'Demo (BACnet/IP devices)'
                : this.mode === 'bacnet'
                  ? 'Demo (BACnet MS/TP node)'
                  : this.mode === 'profibus'
                    ? 'Demo (PROFIBUS DP slave)'
                    : this.mode === 'dnp3-master'
                      ? 'Demo (DNP3 master polling you)'
                      : this.mode === 'dmx'
                        ? 'Demo (DMX512 source)'
                        : this.mode === 'master'
                          ? 'Demo (master polling you)'
                          : 'Demo (bus traffic)';
  }
  get isOpen(): boolean {
    return this.opened;
  }

  async open(bus: BusSettings): Promise<void> {
    if (this.opened) throw new Error('Port is already open');
    this.bus = { ...bus };
    this.opened = true;
    if (this.mode === 'dnp3-master') {
      let seq = 0;
      const poll = (message: number) => {
        if (this.opened)
          this.dataE.emit({
            bytes: dnp3.build({ dest: 10, src: 1, message, seq: seq++ & 0x0f }),
            t: this.now(),
          });
      };
      poll(0);
      this.dnp3Timers.push(
        setInterval(() => poll(2), 1000),
        setInterval(() => poll(0), 8000),
      );
    }
    if (this.mode === 'dmx') {
      let n = 0;
      this.dmxTimer = setInterval(() => {
        if (!this.opened) return;
        n++;
        const frame = new Uint8Array(25);
        for (let i = 1; i <= 24; i++) frame[i] = i <= 3 ? (n * 5 * i) & 0xff : i === 4 ? 255 : 0; // 1–3 run, 4 full
        this.simulateBreak();
        this.dataE.emit({ bytes: frame, t: this.now() });
      }, 40);
    }
    if (this.mode === 'master') {
      this.master = new DemoMaster((bytes) => {
        if (this.opened) this.dataE.emit({ bytes, t: this.now() });
      });
      this.master.start();
    }
    if (this.mode === 'bus') {
      this.traffic = new BusTraffic({
        now: this.now,
        ...this.trafficOpts,
        emit: (bytes) => {
          if (this.opened) this.dataE.emit({ bytes, t: this.now() });
        },
      });
      this.traffic.start();
    }
  }

  async close(): Promise<void> {
    if (!this.opened) return;
    this.teardown({ reason: 'closed' });
  }

  async write(bytes: Uint8Array): Promise<void> {
    if (!this.opened) throw new Error('Port is not open');
    const copy = bytes.slice();
    this.written.push(copy);
    this.log.push({ op: 'write', bytes: copy });
    if (this.mode === 'dnp3-master') {
      // CONFIRM an answer that asks for it, as a real master does
      const p = parseLinkFrame(copy);
      const seg = p.ok ? parseSegment(p.userData) : null;
      const frag = seg && seg.fir && seg.fin ? parseFragment(seg.payload) : null;
      if (frag?.control.con)
        this.inject(
          dnp3.build({
            dest: p.src === 10 ? 10 : p.src,
            src: 1,
            message: 9,
            seq: frag.control.seq,
          }),
        );
      return;
    }
    if (this.mode === 'bus' || this.mode === 'master' || this.mode === 'dmx') return; // independent of what we write (it is recorded above)
    if (this.mode === 'modbus-ascii') {
      // writes may split a frame anywhere: assemble lines before answering
      this.asciiFramer ??= new DelimiterFramer({
        ...ASCII_DELIMITERS,
        onFrame: (frame) => {
          // a bad LRC, a garbled line or another unit address: a real slave stays silent
          const rtu = asciiCheck(frame) ? asciiToRtu(frame) : null;
          const res = rtu ? this.slave.handle(rtu) : null;
          if (res) this.inject(rtuToAscii(res));
        },
      });
      this.asciiFramer.push(copy);
      return;
    }
    if (this.mode === 'modbus-tcp') {
      // TCP delivers a stream: assemble messages by their length field before answering
      this.tcpFramer ??= new MbapFramer({
        onFrame: (frame) => {
          const res = this.slave.handle(appendChecksum(frame.subarray(6), 'crc16-modbus'));
          if (res)
            this.inject(wrapMbap((frame[0]! << 8) | frame[1]!, res.subarray(0, res.length - 2)));
        },
      });
      this.tcpFramer.push(copy);
      return;
    }
    if (this.mode === 'profibus') {
      const answer = this.profibus.handle(copy);
      if (answer) this.inject(answer);
      return;
    }
    if (this.mode === 'bacnet-ip') {
      for (const answer of this.bacnetIp.handle(copy)) this.inject(answer);
      return;
    }
    if (this.mode === 'bacnet') {
      const answer = this.bacnet.handle(copy);
      if (answer) this.inject(answer);
      return;
    }
    if (this.mode === 'dnp3') {
      const answer = this.outstation.handle(copy);
      if (answer) this.inject(answer);
      return;
    }
    const reply = this.mode === 'loopback' ? copy.slice() : this.slave.handle(copy);
    if (reply) this.inject(reply);
  }

  async setBreak(ms: number): Promise<void> {
    if (!this.opened) throw new Error('Port is not open');
    this.breaks.push(ms);
    this.log.push({ op: 'break', ms });
  }

  async reconfigure(bus: BusSettings): Promise<void> {
    if (!this.opened) throw new Error('Port is not open');
    this.bus = { ...bus };
    this.reconfigs.push({ ...bus });
    this.log.push({ op: 'reconfigure', bus: { ...bus } });
  }

  /** Test hook: the receiver saw a BREAK (what Web Serial reports as a `BreakError`). */
  simulateBreak(): void {
    const e = new Error('Break received');
    e.name = 'BreakError';
    this.errorE.emit(e);
  }

  /** Make bytes appear on the receive side after the configured latency. */
  inject(bytes: Uint8Array): void {
    const size = this.chunkSize && this.chunkSize > 0 ? this.chunkSize : bytes.length;
    for (let o = 0; o < bytes.length; o += size) {
      const chunk = bytes.slice(o, o + size);
      const timer = setTimeout(() => {
        this.timers.delete(timer);
        if (this.opened) this.dataE.emit({ bytes: chunk, t: this.now() });
      }, this.latencyMs);
      this.timers.add(timer);
    }
  }

  /** Test hook: behave as if the USB adapter was pulled out. */
  simulateUnplug(): void {
    if (this.opened) this.teardown({ reason: 'lost', error: new Error('Device disconnected') });
  }

  /** Test hook: a recoverable line error (framing/parity/overrun). */
  simulateLineError(message = 'FramingError'): void {
    this.errorE.emit(new Error(message));
  }

  onData(cb: (chunk: RxChunk) => void): () => void {
    return this.dataE.on(cb);
  }
  onClose(cb: (info: TransportCloseInfo) => void): () => void {
    return this.closeE.on(cb);
  }
  onError(cb: (error: Error) => void): () => void {
    return this.errorE.on(cb);
  }

  private teardown(info: TransportCloseInfo): void {
    this.opened = false;
    for (const t of this.dnp3Timers) clearInterval(t);
    this.dnp3Timers = [];
    if (this.dmxTimer) clearInterval(this.dmxTimer);
    this.dmxTimer = null;
    this.traffic?.stop();
    this.traffic = null;
    this.master?.stop();
    this.master = null;
    this.asciiFramer = null;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.closeE.emit(info);
  }
}
