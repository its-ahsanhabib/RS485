import { Emitter } from '../util/emitter';
import type { RxChunk, Transport, TransportCloseInfo } from './transport';

/** Where the app looks for the bridge by default (`tools/bridge/rs485-bridge.mjs`). */
export const DEFAULT_BRIDGE_URL = 'ws://127.0.0.1:8765';

/** Check what the user typed. Returns a readable problem, or `null` when it is usable. */
export function bridgeUrlProblem(text: string): string | null {
  let u: URL;
  try {
    u = new URL(text.trim());
  } catch {
    return 'Enter an address such as ws://127.0.0.1:8765';
  }
  if (u.protocol !== 'ws:' && u.protocol !== 'wss:')
    return 'The address must start with ws:// or wss://';
  if (!u.hostname) return 'The address needs a host';
  return null;
}

export const OPEN_TIMEOUT_MS = 5000;

/** The part of the browser's WebSocket that we use, so tests can supply their own. */
export type WebSocketLike = {
  binaryType: string;
  readyState: number;
  send(data: Uint8Array): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, cb: (ev: never) => void): void;
};
export type WebSocketCtor = new (url: string) => WebSocketLike;

const OPEN = 1;

/**
 * A byte pipe over a WebSocket to the local bridge (`tools/bridge`), which relays to a TCP device.
 * Serial settings do not apply: there is no baud rate, parity or BREAK on a network link.
 */
export class WebSocketTransport implements Transport {
  readonly kind = 'ws' as const;
  private dataE = new Emitter<RxChunk>();
  private closeE = new Emitter<TransportCloseInfo>();
  private errorE = new Emitter<Error>();
  private ws: WebSocketLike | null = null;
  private opened = false;
  private closing = false;

  constructor(
    readonly url: string,
    private Ctor: WebSocketCtor = globalThis.WebSocket as unknown as WebSocketCtor,
    private now: () => number = () => performance.now(),
    private timeoutMs = OPEN_TIMEOUT_MS,
  ) {}

  get label(): string {
    return this.url.replace(/^wss?:\/\//, '');
  }

  get isOpen(): boolean {
    return this.opened;
  }

  open(): Promise<void> {
    if (this.opened || this.ws) return Promise.reject(new Error('Already connected'));
    if (!this.Ctor) return Promise.reject(new Error('WebSockets are not available here'));
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let ws: WebSocketLike;
      try {
        ws = new this.Ctor(this.url);
      } catch (e) {
        reject(e instanceof Error ? e : new Error(String(e)));
        return;
      }
      this.ws = ws;
      ws.binaryType = 'arraybuffer';
      const fail = (why: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.ws = null;
        try {
          ws.close();
        } catch {
          /* already closed */
        }
        reject(new Error(why));
      };
      const timer = setTimeout(
        () => fail(`No answer from ${this.label}. Is the bridge running?`),
        this.timeoutMs,
      );
      ws.addEventListener('open', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.opened = true;
        resolve();
      });
      ws.addEventListener('message', ((ev: { data: unknown }) => {
        const d = ev.data;
        if (d instanceof ArrayBuffer) this.dataE.emit({ bytes: new Uint8Array(d), t: this.now() });
        else if (ArrayBuffer.isView(d)) {
          this.dataE.emit({
            bytes: new Uint8Array(d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength)),
            t: this.now(),
          });
        }
        // text frames carry no bus data
      }) as (ev: never) => void);
      ws.addEventListener('error', () => {
        if (!settled) fail(`Cannot reach ${this.label}. Is the bridge running?`);
      });
      ws.addEventListener('close', ((ev: { code?: number; reason?: string }) => {
        if (!settled)
          return fail(ev.reason || `Cannot reach ${this.label}. Is the bridge running?`);
        if (!this.opened) return;
        this.opened = false;
        this.ws = null;
        if (this.closing || ev.code === 1000 || ev.code === 1001) {
          // 1000 from the bridge means the device hung up
          this.closeE.emit(
            this.closing
              ? { reason: 'closed' }
              : {
                  reason: 'lost',
                  error: new Error(ev.reason || 'The device closed the connection'),
                },
          );
        } else {
          this.closeE.emit({
            reason: 'error',
            error: new Error(ev.reason || `Connection closed (code ${ev.code ?? '?'})`),
          });
        }
      }) as (ev: never) => void);
    });
  }

  async close(): Promise<void> {
    const ws = this.ws;
    if (!ws) return;
    if (!this.opened) {
      this.ws = null;
      try {
        ws.close();
      } catch {
        /* ignore */
      }
      return;
    }
    this.closing = true;
    try {
      ws.close(1000);
    } catch {
      /* ignore */
    }
    // The close event is what reports "closed"; don't hang if the peer never answers.
    await new Promise<void>((r) => {
      const off = this.onClose(() => {
        off();
        r();
      });
      setTimeout(() => {
        off();
        if (this.opened) {
          this.opened = false;
          this.ws = null;
          this.closeE.emit({ reason: 'closed' });
        }
        r();
      }, 1000);
    });
  }

  async write(bytes: Uint8Array): Promise<void> {
    if (!this.ws || !this.opened || this.ws.readyState !== OPEN) throw new Error('Not connected');
    this.ws.send(bytes);
  }

  async setBreak(): Promise<void> {
    throw new Error('A network link has no BREAK signal (serial ports only)');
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
}
