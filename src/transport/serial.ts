import { Emitter } from '../util/emitter';
import type { RxChunk, Transport, TransportCloseInfo } from './transport';
import type { BusSettings } from './types';

/** Big enough to survive a busy UI thread at 921600 baud. */
export const READ_BUFFER_SIZE = 16384;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface UsbFilter {
  usbVendorId: number;
  usbProductId?: number;
}

function serialApi(): Serial | null {
  const nav = (globalThis as { navigator?: Navigator }).navigator;
  return nav && 'serial' in nav && nav.serial ? nav.serial : null;
}

/**
 * Ask the user to pick a port. Resolves `null` if they cancel the picker.
 * `filters` optionally restricts the list to USB VID/PIDs.
 */
export async function requestPort(filters: UsbFilter[] = []): Promise<SerialPort | null> {
  const serial = serialApi();
  if (!serial) throw new Error('Web Serial is not available in this browser');
  try {
    return await serial.requestPort(filters.length ? { filters } : {});
  } catch (e) {
    if ((e as { name?: string }).name === 'NotFoundError') return null; // picker dismissed
    throw e;
  }
}

/** Ports the user has already granted to this site. */
export async function getKnownPorts(): Promise<SerialPort[]> {
  const serial = serialApi();
  return serial ? serial.getPorts() : [];
}

export function portLabel(port: SerialPort): string {
  const { usbVendorId, usbProductId } = port.getInfo();
  if (usbVendorId === undefined) return 'Serial port';
  const hex = (n: number) => n.toString(16).toUpperCase().padStart(4, '0');
  return `USB ${hex(usbVendorId)}:${usbProductId === undefined ? '----' : hex(usbProductId)}`;
}

const asError = (e: unknown): Error => (e instanceof Error ? e : new Error(String(e)));

export class SerialTransport implements Transport {
  readonly kind = 'serial' as const;
  private dataE = new Emitter<RxChunk>();
  private closeE = new Emitter<TransportCloseInfo>();
  private errorE = new Emitter<Error>();
  private opened = false;
  private finished = true;
  private keepReading = false;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private readLoopDone: Promise<void> = Promise.resolve();
  private opChain: Promise<unknown> = Promise.resolve();

  constructor(
    readonly port: SerialPort,
    private now: () => number = () => performance.now(),
  ) {}

  get label(): string {
    return portLabel(this.port);
  }

  get isOpen(): boolean {
    return this.opened;
  }

  async open(bus: BusSettings): Promise<void> {
    if (this.opened) throw new Error('Port is already open');
    await this.port.open({
      baudRate: bus.baudRate,
      dataBits: bus.dataBits,
      parity: bus.parity,
      stopBits: bus.stopBits,
      flowControl: 'none',
      bufferSize: READ_BUFFER_SIZE,
    });
    this.opened = true;
    this.finished = false;
    this.keepReading = true;
    this.port.addEventListener('disconnect', this.onDisconnect);
    this.readLoopDone = this.readLoop();
  }

  async close(): Promise<void> {
    if (this.finished) return;
    this.keepReading = false;
    await this.stopReading();
    // Let queued writes settle so the writable is unlocked before closing.
    await this.opChain.catch(() => undefined);
    await this.finish({ reason: 'closed' });
  }

  write(bytes: Uint8Array): Promise<void> {
    const copy = bytes.slice(); // the stream may take ownership of the buffer
    return this.enqueue(async () => {
      const writable = this.port.writable;
      if (!this.opened || !writable) throw new Error('Port is not open');
      const writer = writable.getWriter();
      try {
        await writer.write(copy);
      } finally {
        writer.releaseLock();
      }
    });
  }

  setBreak(ms: number): Promise<void> {
    return this.enqueue(async () => {
      if (!this.opened) throw new Error('Port is not open');
      await this.port.setSignals({ break: true });
      try {
        await sleep(Math.max(0, ms));
      } finally {
        await this.port.setSignals({ break: false });
      }
    });
  }

  /**
   * Web Serial cannot change the baud rate of an open port, so this closes and reopens it. Queued
   * writes finish first (`close()` waits for them). The reader is restarted; subscribers see nothing.
   */
  reconfigure(bus: BusSettings): Promise<void> {
    return this.enqueue(async () => {
      if (!this.opened) throw new Error('Port is not open');
      this.keepReading = false;
      await this.stopReading();
      await this.port.close();
      await this.port.open({
        baudRate: bus.baudRate,
        dataBits: bus.dataBits,
        parity: bus.parity,
        stopBits: bus.stopBits,
        flowControl: 'none',
        bufferSize: READ_BUFFER_SIZE,
      });
      this.keepReading = true;
      this.readLoopDone = this.readLoop();
    });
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

  /** One operation at a time on the port; a failure doesn't poison later operations. */
  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.opChain.then(fn);
    this.opChain = p.catch(() => undefined);
    return p;
  }

  private async readLoop(): Promise<void> {
    let fatal: Error | undefined;
    // `port.readable` is replaced after a recoverable error and becomes null when the device is lost.
    while (this.keepReading && this.port.readable) {
      const reader = this.port.readable.getReader();
      this.reader = reader;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value && value.length > 0) this.dataE.emit({ bytes: value, t: this.now() });
        }
      } catch (e) {
        const err = asError(e);
        if (this.keepReading) {
          if (this.port.readable)
            this.errorE.emit(err); // recoverable: loop continues
          else fatal = err;
        }
      } finally {
        reader.releaseLock();
        this.reader = null;
      }
    }
    if (this.keepReading) {
      // The loop ended on its own, so the device went away or the stream broke.
      this.keepReading = false;
      await this.finish({
        reason: fatal ? 'error' : 'lost',
        error: fatal ?? new Error('Serial port closed unexpectedly'),
      });
    }
  }

  private async stopReading(): Promise<void> {
    try {
      await this.reader?.cancel();
    } catch {
      /* stream already errored */
    }
    await this.readLoopDone;
  }

  private onDisconnect = (): void => {
    if (this.finished) return;
    this.keepReading = false;
    void this.stopReading().then(() =>
      this.finish({ reason: 'lost', error: new Error('Device disconnected') }),
    );
  };

  /** Idempotent teardown: close the port, drop listeners, tell subscribers once. */
  private async finish(info: TransportCloseInfo): Promise<void> {
    if (this.finished) return;
    this.finished = true;
    this.opened = false;
    this.port.removeEventListener('disconnect', this.onDisconnect);
    try {
      await this.port.close();
    } catch {
      /* already closed or device gone */
    }
    this.closeE.emit(info);
  }
}
