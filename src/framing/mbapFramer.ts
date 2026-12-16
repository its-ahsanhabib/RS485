import { concatBytes } from '../util/hex';

/** Longest value the MBAP length field may hold (unit id + a 253-byte PDU). */
const MAX_LENGTH_FIELD = 254;

export interface MbapFramerOptions {
  onFrame(frame: Uint8Array): void;
  /** Bytes that cannot be the start of a Modbus TCP message were thrown away. */
  onBad?(dropped: number, reason: string): void;
}

/**
 * Cuts a TCP byte stream into Modbus TCP messages using the MBAP length field. TCP may deliver half a
 * message or three at once; this handles both. A header that cannot be Modbus (protocol id other than 0,
 * absurd length) means the stream is out of step, so everything buffered is dropped.
 */
export class MbapFramer {
  private buf: Uint8Array = new Uint8Array(0);

  constructor(private o: MbapFramerOptions) {}

  reset(): void {
    this.buf = new Uint8Array(0);
  }

  push(bytes: Uint8Array): void {
    this.buf = concatBytes(this.buf, bytes);
    for (;;) {
      const b = this.buf;
      if (b.length < 6) return;
      const pid = (b[2]! << 8) | b[3]!;
      const len = (b[4]! << 8) | b[5]!;
      if (pid !== 0 || len < 2 || len > MAX_LENGTH_FIELD) {
        const dropped = b.length;
        this.buf = new Uint8Array(0);
        this.o.onBad?.(
          dropped,
          pid !== 0 ? `protocol id ${pid} is not 0` : `length field ${len} is not valid`,
        );
        return;
      }
      if (b.length < 6 + len) return;
      this.buf = b.slice(6 + len);
      this.o.onFrame(b.slice(0, 6 + len));
    }
  }
}
