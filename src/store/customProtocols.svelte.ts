import { liveQuery } from 'dexie';
import { getDb } from './db';
import {
  compileCustomProtocol,
  validateCustomDefinition,
  type CustomProtocolDef,
} from '../protocols/custom';
import { registerProtocol, unregisterProtocol } from '../protocols/registry';
import { toast } from '../ui/toasts.svelte';

/** Bumped whenever the set of registered custom protocols changes, so UI lists can re-read the registry. */
export const customState = $state({
  version: 0,
  ids: [] as string[],
  problems: {} as Record<string, string[]>,
});

let registered = new Set<string>();
let started: Promise<void> | null = null;

/** Make the registry match the stored definitions. Invalid ones are skipped and reported. */
export function applyDefinitions(defs: readonly CustomProtocolDef[]): void {
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping only; the reactive copy is customState.ids
  const next = new Set<string>();
  const problems: Record<string, string[]> = {};
  for (const def of defs) {
    const issues = validateCustomDefinition(def);
    if (issues.length) {
      problems[def.id] = issues;
      continue;
    }
    try {
      registerProtocol(compileCustomProtocol(def)); // re-registering an id replaces the old plugin
      next.add(def.id);
    } catch (e) {
      problems[def.id] = [e instanceof Error ? e.message : String(e)];
    }
  }
  for (const id of registered) if (!next.has(id)) unregisterProtocol(id);
  registered = next;
  customState.ids = [...next];
  customState.problems = problems;
  customState.version++;
}

/**
 * Keep the protocol registry in step with the database (so an import, an edit or a delete shows up
 * everywhere at once). Resolves after the first sync, so callers can rely on stored custom
 * protocols being registered.
 */
export function watchCustomProtocols(): Promise<void> {
  return (started ??= new Promise<void>((resolve) => {
    let first = true;
    liveQuery(() => getDb().customProtocols.toArray()).subscribe({
      next: (defs) => {
        const before = Object.keys(customState.problems).length;
        applyDefinitions(defs);
        if (first) {
          first = false;
          const bad = Object.keys(customState.problems);
          if (bad.length)
            toast(
              'error',
              `Custom protocol${bad.length > 1 ? 's' : ''} ${bad.join(', ')} could not be loaded; open Library → Protocols to see why.`,
            );
          resolve();
        } else if (Object.keys(customState.problems).length > before) {
          toast(
            'error',
            'A custom protocol definition is invalid; open Library → Protocols to see why.',
          );
        }
      },
      error: () => {
        if (first) {
          first = false;
          resolve(); // storage unavailable: carry on without custom protocols
        }
      },
    });
  }));
}
