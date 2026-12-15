import { app, persistUi } from './state.svelte';
import { getDb } from '../store/db';
import { applyImport } from '../store/exportImport';
import {
  buildShareDoc,
  makeShareLink,
  parseShare,
  shareTokenFromHash,
  type ShareKind,
} from '../store/share';
import { initStore, refreshStorage } from '../store/state.svelte';
import type { PendingImport } from '../modes/library/ImportDialog.svelte';
import { toast } from '../ui/toasts.svelte';

/** A link to show when the clipboard isn't available. */
export const shareUi = $state({ link: null as string | null, chars: 0 });

/**
 * The shared item waiting for the user's confirmation. `$state.raw` keeps it a plain object (a
 * Proxy can't be stored in IndexedDB); it must be a reassigned variable, not a property of a raw
 * object (property writes on a raw object aren't tracked), hence the getter.
 */
let pending = $state.raw<PendingImport | null>(null);
export const pendingShare = (): PendingImport | null => pending;

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Build a link for one packet or register map and put it on the clipboard. */
export async function shareRecord(kind: ShareKind, id: string, what: string): Promise<void> {
  try {
    const doc = await buildShareDoc(getDb(), kind, id);
    const link = makeShareLink(doc, location.origin + location.pathname);
    if (link.tooLong) {
      toast(
        'error',
        `"${what}" is too big for a link (${link.chars.toLocaleString()} characters). Export it as a file instead.`,
      );
      return;
    }
    try {
      await navigator.clipboard.writeText(link.url);
      toast(
        'success',
        `Link to "${what}" copied (${link.chars.toLocaleString()} characters). Everything is inside the link; nothing is uploaded.`,
      );
    } catch {
      shareUi.link = link.url; // clipboard blocked: show it so it can be copied by hand
      shareUi.chars = link.chars;
    }
  } catch (e) {
    toast('error', `Could not make a link: ${msg(e)}`);
  }
}

/** If the address carries a shared item, decode it and ask before adding anything. */
export function checkShareHash(): void {
  const token = shareTokenFromHash(location.hash);
  if (token === null) return;
  pending = { fileName: 'a shared link', result: parseShare(token) };
}

function clearHash(): void {
  history.replaceState(null, '', location.pathname + location.search);
}

export function cancelShare(): void {
  pending = null;
  clearHash();
}

export async function confirmShare(): Promise<void> {
  const p = pending;
  pending = null;
  clearHash();
  if (!p || !p.result.ok) return;
  try {
    await initStore(); // the database must be open
    const s = await applyImport(getDb(), p.result.doc, 'merge');
    const added = Object.values(s.added).reduce((a, b) => a + b, 0);
    const same = Object.values(s.unchanged).reduce((a, b) => a + b, 0);
    toast(
      'success',
      added
        ? `Added ${added} item${added === 1 ? '' : 's'} from the link to your library.`
        : same
          ? 'You already have this.'
          : 'Nothing to add.',
    );
    void refreshStorage();
    app.mode = 'library';
    persistUi();
  } catch (e) {
    toast('error', `Could not add the shared item: ${msg(e)}`);
  }
}
