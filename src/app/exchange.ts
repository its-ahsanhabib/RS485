import { app } from './state.svelte';
import { onBusEvent, send } from './connection';
import { runExclusive, waitForQuiet } from './requestQueue';
import { performExchange, type AttemptOutcome, type ExchangeResult } from '../protocols/exchange';
import type { ProtocolPlugin } from '../protocols/types';
import { charTimeMs } from '../transport/types';

export interface RequestOptions {
  timeoutMs: number;
  retries: number;
  stripEcho?: boolean;
  signal?: AbortSignal;
  onAttempt?: (attempt: number, total: number) => void;
  onOutcome?: (o: AttemptOutcome) => void;
}

/** Send one request on the connected port and wait for its answer, queued behind other requests. */
export function request(
  plugin: ProtocolPlugin,
  frame: Uint8Array,
  opts: RequestOptions,
): Promise<ExchangeResult> {
  return runExclusive(() => {
    const bus = { ...app.bus };
    const gap = plugin.gapThresholdMs?.(bus) ?? 0;
    return performExchange(
      {
        send,
        onRx: (cb) => onBusEvent((e) => e.dir === 'rx' && cb(e)),
      },
      plugin,
      frame,
      {
        ...opts,
        txTimeMs: frame.length * charTimeMs(bus),
        gapMs: Math.max(gap, 2),
        beforeAttempt: () => waitForQuiet(gap),
      },
    );
  });
}
