import { app } from './state.svelte';
import { send } from './connection';
import { request } from './exchange';
import { getDb } from '../store/db';
import { loadCapture } from '../store/repo';
import {
  EXPORT_ALL,
  buildExport,
  serializeDocument,
  type ExportSelection,
} from '../store/exportImport';
import { captureToCsv } from '../store/csv';
import { saveTextFile, timestampedName } from '../store/fileIO';
import { refreshStorage } from '../store/state.svelte';
import { getProtocol } from '../protocols/registry';
import { parseHex } from '../util/hex';
import type { Packet } from '../store/types';
import { builder } from '../modes/builder/state.svelte';
import { toast } from '../ui/toasts.svelte';

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Export records (or everything) to a .json file. */
export async function exportToFile(
  selection: ExportSelection = EXPORT_ALL,
  what = 'everything',
): Promise<void> {
  try {
    const doc = await buildExport(getDb(), selection, { bus: { ...app.bus } });
    const result = await saveTextFile(timestampedName('rs485kit', 'json'), serializeDocument(doc));
    if (result === 'saved') toast('success', `Exported ${what}.`);
  } catch (e) {
    toast('error', `Export failed: ${msg(e)}`);
  }
}

export async function exportCaptureCsv(id: string): Promise<void> {
  try {
    const cap = await loadCapture(getDb(), id);
    if (!cap) throw new Error('Capture not found');
    const safe = cap.name.replace(/[^\w.-]+/g, '_') || 'capture';
    const result = await saveTextFile(timestampedName(safe, 'csv'), captureToCsv(cap), 'text/csv');
    if (result === 'saved') toast('success', `Exported "${cap.name}" as CSV.`);
  } catch (e) {
    toast('error', `CSV export failed: ${msg(e)}`);
  }
}

/** Transmit a saved packet now. Known protocols wait for and report the response. */
export async function sendPacketNow(p: Packet): Promise<void> {
  if (app.port.status !== 'connected') {
    toast('error', 'Not connected. Connect a port or open the Demo port first.');
    return;
  }
  const parsed = parseHex(p.hex);
  if (parsed.error || parsed.bytes.length === 0) {
    toast(
      'error',
      `"${p.name}" has no valid bytes to send${parsed.error ? ` (${parsed.error})` : ''}.`,
    );
    return;
  }
  try {
    const plugin = getProtocol(p.protocol);
    if (!plugin) {
      await send(parsed.bytes);
      toast(
        'info',
        `Sent ${parsed.bytes.length} bytes of "${p.name}" (no decoder for "${p.protocol}", response not awaited).`,
      );
      return;
    }
    const r = await request(plugin, parsed.bytes, {
      timeoutMs: builder.timeoutMs,
      retries: builder.retries,
      stripEcho: builder.stripEcho,
    });
    const ok = r.status === 'ok' || r.status === 'broadcast';
    toast(
      ok ? 'success' : 'error',
      `${p.name}: ${r.message}${r.elapsedMs !== null ? ` (${r.elapsedMs.toFixed(0)} ms)` : ''}`,
    );
  } catch (e) {
    toast('error', `Could not send "${p.name}": ${msg(e)}`);
  }
}

/** Call after bulk changes so the storage numbers catch up. */
export const afterDataChange = (): void => void refreshStorage();
