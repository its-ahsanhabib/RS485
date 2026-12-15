/**
 * Wait `ms`, or less if `signal` aborts (it then resolves, never rejects). The abort listener is
 * removed as soon as the wait ends, so a long-running loop doesn't accumulate listeners.
 */
export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}
