import { liveQuery } from 'dexie';

/**
 * A reactive view of an IndexedDB query: re-runs whenever the tables it read change.
 * Call `destroy()` (e.g. from `onDestroy`) to unsubscribe.
 */
export function liveQueryState<T>(querier: () => T | Promise<T>, initial: T) {
  let value = $state(initial);
  let error = $state<string | null>(null);
  const sub = liveQuery(querier).subscribe({
    next: (v) => {
      value = v;
      error = null;
    },
    error: (e: unknown) => {
      error = e instanceof Error ? e.message : String(e);
    },
  });
  return {
    get value() {
      return value;
    },
    get error() {
      return error;
    },
    destroy: () => sub.unsubscribe(),
  };
}
