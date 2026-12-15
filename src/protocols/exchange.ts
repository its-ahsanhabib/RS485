import { concatBytes, formatHex } from '../util/hex';
import type { ParsedFrame, ProtocolPlugin } from './types';

/** The two things an exchange needs from the port. Kept abstract so tests can plug in a mock. */
export interface ExchangeIO {
  send(bytes: Uint8Array): Promise<void>;
  /** Subscribe to received chunks. Returns the unsubscribe function. */
  onRx(cb: (chunk: { bytes: Uint8Array; t: number }) => void): () => void;
}

export interface ExchangeOptions {
  /** How long to wait for the response after the request has left the wire. */
  timeoutMs: number;
  /** Extra attempts after the first (0 = try once). */
  retries: number;
  /** Time the request itself takes on the wire; added to the timeout. */
  txTimeMs?: number;
  /** Silence that ends a response whose length cannot be known (custom function codes). */
  gapMs?: number;
  /** Drop an echo of our own request from the front of the received bytes (some adapters echo). */
  stripEcho?: boolean;
  signal?: AbortSignal;
  /** Called before every attempt, e.g. to wait for bus silence. */
  beforeAttempt?: () => Promise<void>;
  onAttempt?: (attempt: number, total: number) => void;
  /** Called once per attempt with what happened (for statistics). */
  onOutcome?: (o: AttemptOutcome) => void;
  now?: () => number;
}

export interface AttemptOutcome {
  attempt: number;
  outcome: 'ok' | 'exception' | 'timeout' | 'crc' | 'mismatch' | 'error' | 'aborted';
  /** Response time for outcomes that received bytes. */
  elapsedMs: number | null;
}

export type ExchangeStatus =
  'ok' | 'exception' | 'timeout' | 'crc' | 'mismatch' | 'broadcast' | 'aborted' | 'error';

export interface ExchangeResult {
  status: ExchangeStatus;
  attempts: number;
  request: Uint8Array;
  requestParsed: ParsedFrame;
  /** The frame that ended the last attempt (also for crc/mismatch), if any bytes made one. */
  response: Uint8Array | null;
  parsed: ParsedFrame | null;
  /** From the end of the transmit hand-off to the last byte of the response. */
  elapsedMs: number | null;
  message: string;
}

/** Wait after a broadcast: devices need a moment before they accept the next request. */
export const BROADCAST_TURNAROUND_MS = 100;

type Outcome =
  | { kind: 'frame'; bytes: Uint8Array; t: number; t0: number }
  | { kind: 'timeout'; partial: Uint8Array }
  | { kind: 'error'; message: string }
  | { kind: 'aborted' };

const startsWith = (buf: Uint8Array, prefix: Uint8Array) =>
  buf.length >= prefix.length && prefix.every((b, i) => buf[i] === b);

/**
 * Send `request`, wait for its response, retrying on timeout / CRC error / unexpected frame.
 * A valid exception response is a real answer and is not retried. Never throws.
 */
export async function performExchange(
  io: ExchangeIO,
  plugin: ProtocolPlugin,
  request: Uint8Array,
  opts: ExchangeOptions,
): Promise<ExchangeResult> {
  const now = opts.now ?? (() => performance.now());
  const requestParsed = plugin.parse(request, { direction: 'request' });
  const total = Math.max(1, Math.floor(opts.retries) + 1);
  const base = { request, requestParsed };

  const result = (
    status: ExchangeStatus,
    attempts: number,
    message: string,
    extra: Partial<ExchangeResult> = {},
  ): ExchangeResult => ({
    ...base,
    status,
    attempts,
    response: null,
    parsed: null,
    elapsedMs: null,
    message,
    ...extra,
  });

  const attemptOnce = (): Promise<Outcome> =>
    new Promise<Outcome>((resolve) => {
      let buf: Uint8Array = new Uint8Array(0);
      let echoResolved = !opts.stripEcho;
      let done = false;
      let t0: number | null = null;
      let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
      let gapTimer: ReturnType<typeof setTimeout> | undefined;

      const finishWith = (o: Outcome) => {
        if (done) return;
        done = true;
        off();
        clearTimeout(timeoutTimer);
        clearTimeout(gapTimer);
        opts.signal?.removeEventListener('abort', onAbort);
        resolve(o);
      };
      const onAbort = () => finishWith({ kind: 'aborted' });

      const check = (t: number) => {
        if (!echoResolved) {
          if (buf.length < request.length && startsWith(request, buf)) return; // maybe a partial echo
          if (startsWith(buf, request)) buf = buf.slice(request.length);
          echoResolved = true;
        }
        if (buf.length === 0) return;
        const need = plugin.expectedResponseLength?.(buf) ?? 'unknown';
        if (need === null) return;
        if (need === 'unknown') {
          clearTimeout(gapTimer);
          gapTimer = setTimeout(
            () => finishWith({ kind: 'frame', bytes: buf, t: now(), t0: t0 ?? now() }),
            opts.gapMs ?? 5,
          );
          return;
        }
        if (buf.length >= need) {
          finishWith({ kind: 'frame', bytes: buf.slice(0, need), t, t0: t0 ?? t });
        }
      };

      const off = io.onRx((chunk) => {
        if (done) return;
        buf = concatBytes(buf, chunk.bytes);
        check(chunk.t);
      });

      if (opts.signal?.aborted) return finishWith({ kind: 'aborted' });
      opts.signal?.addEventListener('abort', onAbort, { once: true });

      io.send(request).then(
        () => {
          if (done) return;
          t0 = now();
          timeoutTimer = setTimeout(
            () => finishWith({ kind: 'timeout', partial: buf }),
            opts.timeoutMs + (opts.txTimeMs ?? 0),
          );
        },
        (e: unknown) =>
          finishWith({ kind: 'error', message: e instanceof Error ? e.message : String(e) }),
      );
    });

  // One-way protocols and broadcasts: nobody answers, so don't wait.
  if (plugin.expectsResponse?.(requestParsed) === false) {
    try {
      await opts.beforeAttempt?.();
      opts.onAttempt?.(1, 1);
      await io.send(request);
    } catch (e) {
      return result('error', 1, e instanceof Error ? e.message : String(e));
    }
    await new Promise((r) => setTimeout(r, BROADCAST_TURNAROUND_MS));
    return result('broadcast', 1, 'Sent (no response expected)');
  }

  let last = result('timeout', 0, 'No attempt made');
  for (let attempt = 1; attempt <= total; attempt++) {
    if (opts.signal?.aborted) return result('aborted', attempt - 1, 'Cancelled');
    opts.onAttempt?.(attempt, total);
    try {
      await opts.beforeAttempt?.();
    } catch (e) {
      return result('error', attempt, e instanceof Error ? e.message : String(e));
    }
    const o = await attemptOnce();
    const report = (outcome: AttemptOutcome['outcome'], elapsedMs: number | null = null) =>
      opts.onOutcome?.({ attempt, outcome, elapsedMs });

    if (o.kind === 'aborted') {
      report('aborted');
      return result('aborted', attempt, 'Cancelled');
    }
    if (o.kind === 'error') {
      report('error');
      return result('error', attempt, o.message);
    }

    if (o.kind === 'timeout') {
      report('timeout');
      last = result(
        'timeout',
        attempt,
        o.partial.length
          ? `Timeout: incomplete response (${o.partial.length} bytes: ${formatHex(o.partial)})`
          : `Timeout: no response within ${opts.timeoutMs} ms`,
        { response: o.partial.length ? o.partial : null },
      );
      continue;
    }

    const elapsedMs = Math.max(0, o.t - o.t0);
    if (!plugin.checkIntegrity(o.bytes)) {
      report('crc', elapsedMs);
      last = result('crc', attempt, 'Response failed the CRC check', {
        response: o.bytes,
        parsed: plugin.parse(o.bytes, { direction: 'response', request: requestParsed }),
        elapsedMs,
      });
      continue;
    }
    const parsed = plugin.parse(o.bytes, { direction: 'response', request: requestParsed });
    if (plugin.pair && !plugin.pair(requestParsed, parsed)) {
      report('mismatch', elapsedMs);
      last = result(
        'mismatch',
        attempt,
        'Response does not match the request (other slave or function)',
        {
          response: o.bytes,
          parsed,
          elapsedMs,
        },
      );
      continue;
    }
    if (parsed.kind === 'exception') {
      report('exception', elapsedMs);
      return result('exception', attempt, parsed.summary, { response: o.bytes, parsed, elapsedMs });
    }
    if (!parsed.valid) {
      report('crc', elapsedMs);
      last = result('crc', attempt, parsed.reason ?? 'Malformed response', {
        response: o.bytes,
        parsed,
        elapsedMs,
      });
      continue;
    }
    report('ok', elapsedMs);
    return result('ok', attempt, parsed.summary, { response: o.bytes, parsed, elapsedMs });
  }
  return last;
}
