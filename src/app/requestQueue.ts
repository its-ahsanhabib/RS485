import { onBusEvent } from './connection';

/**
 * One request/response transaction at a time on the whole port. Every mode that polls or sends
 * a request (builder, poller, simulator) runs inside `runExclusive`, so requests never overlap.
 */
let chain: Promise<unknown> = Promise.resolve();

export function runExclusive<T>(fn: () => Promise<T>): Promise<T> {
  const p = chain.then(fn);
  chain = p.then(
    () => undefined,
    () => undefined,
  );
  return p;
}

let lastActivity = -Infinity;
let tracking = false;

function track(): void {
  if (tracking) return;
  tracking = true;
  onBusEvent(() => {
    lastActivity = performance.now();
  });
}

/** Resolve once the bus has been quiet for `gapMs` (the protocol's inter-frame silence). */
export async function waitForQuiet(gapMs: number): Promise<void> {
  track();
  for (;;) {
    const wait = lastActivity + gapMs - performance.now();
    if (wait <= 0) return;
    await new Promise((r) => setTimeout(r, wait));
  }
}

/** Start tracking bus activity early (call once at startup). */
export function startActivityTracking(): void {
  track();
}
