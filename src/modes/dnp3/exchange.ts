import { dnp3 } from '../../protocols/dnp3';
import { iinNames } from '../../protocols/dnp3/application';
import type { ExchangeIO } from '../../protocols/exchange';
import { Dnp3Receiver, type ReceivedFragment } from './receiver';

export type Dnp3Status = 'ok' | 'timeout' | 'aborted' | 'error';

export interface Dnp3ExchangeOptions {
  /** Link address of the outstation we expect to answer, and our own. */
  outstation: number;
  master: number;
  /** How long to wait for the first fragment, and for each following one. */
  timeoutMs: number;
  /** Extra attempts after a timeout. */
  retries: number;
  signal?: AbortSignal;
  now?: () => number;
  /** Called with each attempt (1-based). */
  onAttempt?: (n: number, total: number) => void;
}

export interface Dnp3Result {
  status: Dnp3Status;
  attempts: number;
  /** Application fragments of the answer, in order. */
  fragments: ReceivedFragment[];
  /** IIN of the last fragment. */
  iin: [number, number] | null;
  iinNames: string[];
  /** CONFIRMs we sent for fragments that asked for one. */
  confirms: number;
  elapsedMs: number | null;
  message: string;
}

const EMPTY = (status: Dnp3Status, attempts: number, message: string): Dnp3Result => ({
  status,
  attempts,
  fragments: [],
  iin: null,
  iinNames: [],
  confirms: 0,
  elapsedMs: null,
  message,
});

/**
 * Send one DNP3 request and collect the complete answer: every link frame of a fragment, and every fragment
 * of a multi-fragment answer (a fragment with CON set is confirmed straight away, as the standard asks,
 * which is also what makes an outstation release its events). Never throws.
 */
export async function performDnp3Exchange(
  io: ExchangeIO,
  request: Uint8Array,
  opts: Dnp3ExchangeOptions,
): Promise<Dnp3Result> {
  const now = opts.now ?? (() => performance.now());
  const total = Math.max(1, Math.floor(opts.retries) + 1);
  let lastTimeout = 'No answer';

  for (let attempt = 1; attempt <= total; attempt++) {
    if (opts.signal?.aborted) return EMPTY('aborted', attempt - 1, 'Cancelled');
    opts.onAttempt?.(attempt, total);
    const fragments: ReceivedFragment[] = [];
    let confirms = 0;
    let wake: (() => void) | null = null;
    const receiver = new Dnp3Receiver((f) => {
      if (f.src !== opts.outstation || f.dest !== opts.master) return; // someone else's traffic
      fragments.push(f);
      wake?.();
    });
    const off = io.onRx((c) => receiver.push(c.bytes));
    const t0 = now();
    try {
      await io.send(request);
    } catch (e) {
      off();
      return EMPTY('error', attempt, e instanceof Error ? e.message : String(e));
    }
    let done = false;
    let handled = 0;
    let timedOut = false;
    try {
      while (!done) {
        // wait for the next fragment (or the timeout, or an abort)
        if (handled >= fragments.length) {
          timedOut = await new Promise<boolean>((resolve) => {
            const timer = setTimeout(() => {
              wake = null;
              resolve(true);
            }, opts.timeoutMs);
            const finish = (t: boolean) => {
              clearTimeout(timer);
              wake = null;
              opts.signal?.removeEventListener('abort', onAbort);
              resolve(t);
            };
            const onAbort = () => finish(true);
            wake = () => finish(false);
            opts.signal?.addEventListener('abort', onAbort, { once: true });
          });
          if (opts.signal?.aborted) {
            off();
            return { ...EMPTY('aborted', attempt, 'Cancelled'), fragments };
          }
          if (timedOut) break;
        }
        const f = fragments[handled++]!;
        if (f.app.control.con) {
          confirms++;
          const confirm = dnp3.build({
            dest: opts.outstation,
            src: opts.master,
            message: 9,
            seq: f.app.control.seq,
          });
          await io.send(confirm).catch(() => undefined);
        }
        done = f.app.control.fin;
      }
    } finally {
      off();
    }
    if (done) {
      const last = fragments[fragments.length - 1]!.app;
      const iin = last.iin;
      return {
        status: 'ok',
        attempts: attempt,
        fragments,
        iin,
        iinNames: iin ? iinNames(iin[0], iin[1]) : [],
        confirms,
        elapsedMs: now() - t0,
        message: 'OK',
      };
    }
    lastTimeout = fragments.length
      ? `Incomplete answer (${fragments.length} fragment${fragments.length === 1 ? '' : 's'}, then silence)`
      : 'No answer';
  }
  return EMPTY('timeout', total, lastTimeout);
}
