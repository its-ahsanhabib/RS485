import { getDb, getSetting, setSetting } from '../../store/db';
import { modbusRtu } from '../../protocols/modbusRtu';
import { getProtocol } from '../../protocols/registry';
import type { RawFields } from '../../protocols/schemaForm';
import { DATA_TYPES, WORD_ORDERS } from '../../decode/dataTypes';
import { builder, normalizeRaw } from './state.svelte';

const KEY = 'builderDraft';

interface Draft {
  protocolId: string;
  /** Forms of every protocol, including the current one. */
  raws: Record<string, RawFields>;
  timeoutMs: number;
  retries: number;
  stripEcho: boolean;
  dataType: string;
  wordOrder: string;
  editingId: string | null;
  packetName: string;
}

const snapshot = (): Draft => ({
  protocolId: builder.protocolId,
  raws: { ...$state.snapshot(builder.raws), [builder.protocolId]: { ...builder.raw } },
  timeoutMs: builder.timeoutMs,
  retries: builder.retries,
  stripEcho: builder.stripEcho,
  dataType: builder.dataType,
  wordOrder: builder.wordOrder,
  editingId: builder.editingId,
  packetName: builder.packetName,
});

/** Take what a saved draft says, ignoring anything that doesn't look right. */
export function applyDraft(d: (Partial<Draft> & { raw?: RawFields }) | undefined): void {
  if (!d || typeof d !== 'object') return;
  // drafts from before the protocol picker had a single `raw` for Modbus RTU
  const saved: Record<string, RawFields> = { ...(d.raws ?? {}) };
  if (d.raw && !saved[modbusRtu.id]) saved[modbusRtu.id] = d.raw;

  const id =
    typeof d.protocolId === 'string' && getProtocol(d.protocolId) ? d.protocolId : modbusRtu.id;
  builder.raws = {};
  for (const [pid, raw] of Object.entries(saved)) {
    const plugin = getProtocol(pid);
    if (plugin && pid !== id) builder.raws[pid] = normalizeRaw(plugin.fieldsSchema, raw);
  }
  builder.protocolId = id;
  builder.raw = normalizeRaw(getProtocol(id)!.fieldsSchema, saved[id]);

  if (Number.isFinite(d.timeoutMs)) builder.timeoutMs = d.timeoutMs!;
  if (Number.isFinite(d.retries)) builder.retries = d.retries!;
  if (typeof d.stripEcho === 'boolean') builder.stripEcho = d.stripEcho;
  if ((DATA_TYPES as readonly string[]).includes(d.dataType ?? ''))
    builder.dataType = d.dataType as never;
  if ((WORD_ORDERS as readonly string[]).includes(d.wordOrder ?? ''))
    builder.wordOrder = d.wordOrder as never;
  builder.editingId = typeof d.editingId === 'string' ? d.editingId : null;
  builder.packetName = typeof d.packetName === 'string' ? d.packetName : '';
}

let started = false;
/** Restore the builder form from IndexedDB, then auto-save every change (debounced). */
export async function startBuilderPersistence(): Promise<void> {
  if (started) return;
  started = true;
  try {
    applyDraft(await getSetting<Partial<Draft>>(getDb(), KEY));
  } catch {
    /* storage unavailable: run without persistence */
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  $effect.root(() => {
    $effect(() => {
      const draft = snapshot(); // reads every field, so any change re-runs this
      clearTimeout(timer);
      timer = setTimeout(() => {
        setSetting(getDb(), KEY, draft).catch(() => {});
      }, 500);
    });
  });
}
