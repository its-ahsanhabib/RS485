/** A SerialPort stand-in built on web streams, close enough to Chrome's for transport tests. */
export class FakeSerialPort extends EventTarget {
  readable: ReadableStream<Uint8Array> | null = null;
  writable: WritableStream<Uint8Array> | null = null;
  openOptions: SerialOptions | null = null;
  written: Uint8Array[] = [];
  signals: Array<{ break?: boolean }> = [];
  loopback = false;
  failOpen: Error | null = null;
  closeCalls = 0;
  private ctrl: ReadableStreamDefaultController<Uint8Array> | null = null;

  constructor(private info: SerialPortInfo = { usbVendorId: 0x0403, usbProductId: 0x6001 }) {
    super();
  }

  getInfo(): SerialPortInfo {
    return this.info;
  }

  async open(options: SerialOptions): Promise<void> {
    if (this.failOpen) throw this.failOpen;
    this.openOptions = options;
    this.makeReadable();
    this.writable = new WritableStream<Uint8Array>({
      write: (chunk) => {
        this.written.push(chunk.slice());
        if (this.loopback) this.push(chunk);
      },
    });
  }

  async close(): Promise<void> {
    this.closeCalls++;
    if (this.readable?.locked || this.writable?.locked) {
      throw new DOMException('streams are locked', 'InvalidStateError');
    }
    this.readable = null;
    this.writable = null;
  }

  async setSignals(s: { break?: boolean }): Promise<void> {
    this.signals.push({ ...s });
  }

  private makeReadable(): void {
    this.readable = new ReadableStream<Uint8Array>({
      start: (c) => {
        this.ctrl = c;
      },
    });
  }

  /** Bytes arriving from the wire. */
  push(bytes: Uint8Array): void {
    this.ctrl?.enqueue(bytes.slice());
  }

  /** Parity/framing error: the stream errors but a fresh `readable` appears, like Chrome. */
  recoverableError(): void {
    this.ctrl?.error(new DOMException('framing', 'FramingError'));
    this.makeReadable();
  }

  /** USB unplug: stream errors, `readable` becomes null, `disconnect` fires. */
  unplug(): void {
    this.ctrl?.error(new DOMException('device lost', 'NetworkError'));
    this.readable = null;
    this.dispatchEvent(new Event('disconnect'));
  }
}

export const asSerialPort = (p: FakeSerialPort): SerialPort => p as unknown as SerialPort;
export const tick = (ms = 0) => new Promise<void>((r) => setTimeout(r, ms));
