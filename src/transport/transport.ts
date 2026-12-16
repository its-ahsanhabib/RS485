import type { BusSettings } from './types';

/** A chunk of received bytes. `t` is `performance.now()` when the chunk was read. */
export interface RxChunk {
  bytes: Uint8Array;
  t: number;
}

export interface TransportCloseInfo {
  /** `closed`: we closed it. `lost`: device unplugged. `error`: fatal read/write failure. */
  reason: 'closed' | 'lost' | 'error';
  error?: Error;
}

/** Everything the app needs from a byte pipe. Implemented by SerialTransport, WebSocketTransport (network, via the bridge) and MockTransport. */
export interface Transport {
  readonly kind: 'serial' | 'mock' | 'ws';
  readonly label: string;
  readonly isOpen: boolean;
  open(bus: BusSettings): Promise<void>;
  /** Idempotent. Releases locks and closes the port. */
  close(): Promise<void>;
  /** Writes are serialised internally; the promise resolves when the bytes were handed off. */
  write(bytes: Uint8Array): Promise<void>;
  /** Hold the line in BREAK for `ms` milliseconds (ordered with writes). */
  setBreak(ms: number): Promise<void>;
  /**
   * Change the line settings of an open port (a close and reopen underneath; the listeners stay).
   * Optional: used for the baud-rate BREAK trick. Ordered with writes, which are sent first.
   */
  reconfigure?(bus: BusSettings): Promise<void>;
  onData(cb: (chunk: RxChunk) => void): () => void;
  onClose(cb: (info: TransportCloseInfo) => void): () => void;
  /** Recoverable errors (framing, parity, overrun). The port stays open. */
  onError(cb: (error: Error) => void): () => void;
}
