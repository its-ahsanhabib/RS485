/**
 * Calls `fn` at most once per `minIntervalMs`, trailing. `trigger()` is cheap to call on every
 * incoming chunk; UI updates stay under ~30 fps while the read loop runs freely.
 */
export function throttled(
  fn: () => void,
  minIntervalMs: number,
  now: () => number = () => performance.now(),
): { trigger(): void; cancel(): void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let last = -Infinity;
  return {
    trigger() {
      if (timer !== null) return;
      const wait = Math.max(0, last + minIntervalMs - now());
      timer = setTimeout(() => {
        timer = null;
        last = now();
        fn();
      }, wait);
    },
    cancel() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    },
  };
}
