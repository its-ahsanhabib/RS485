import { getDb, getSetting, setSetting } from '../../store/db';
import { defaultRaw, type RawFields } from '../../protocols/schemaForm';
import { modbusRtu } from '../../protocols/modbusRtu';
import { DATA_TYPES, WORD_ORDERS } from '../../decode/dataTypes';
import { builder } from './state.svelte';

const KEY = 'builderDraft';

interface Draft {
  raw: RawFields;
  timeoutMs: number;
  retries: number;
  stripEcho: boolean;
  dataType: string;
  wordOrder: string;
  editingId: string | null;
  packetName: string;
}

const snapshot = (): Draft => ({
  raw: { ...builder.raw },
  timeoutMs: builder.timeoutMs,
  retries: builder.retries,
  stripEcho: builder.stripEcho,
  dataType: builder.dataType,
  wordOrder: builder.wordOrder,
  editingId: builder.editingId,
  packetName: builder.packetName,
});

/** Take what a saved draft says, ignoring anything that doesn't look right. */
export function applyDraft(d: Partial<Draft> | undefined): void {
  if (!d || typeof d !== 'object') return;
  const defaults = defaultRaw(modbusRtu.fieldsSchema);
  const raw: RawFields = { ...defaults };
  for (const [k, def] of Object.entries(defaults)) {
    const v = d.raw?.[k];
    if (typeof v === typeof def) raw[k] = v as string | boolean;
  }
  builder.raw = raw;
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
