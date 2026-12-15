import { defaultRaw, type RawFields } from '../../protocols/schemaForm';
import { modbusRtu } from '../../protocols/modbusRtu';
import { getProtocol } from '../../protocols/registry';
import type { FieldsSchema } from '../../protocols/types';
import type { ExchangeResult } from '../../protocols/exchange';
import type { DataType, WordOrder } from '../../decode/dataTypes';

/** Builder state lives here (not in the component) so it survives switching modes. */
export const builder = $state({
  /** The protocol whose form is shown. */
  protocolId: modbusRtu.id,
  /** The form of the current protocol. */
  raw: defaultRaw(modbusRtu.fieldsSchema) as RawFields,
  /** Forms of the other protocols, kept so switching back restores what was typed. */
  raws: {} as Record<string, RawFields>,
  timeoutMs: 1000,
  retries: 1,
  stripEcho: false,
  busy: false,
  attempt: 0,
  attempts: 0,
  result: null as ExchangeResult | null,
  dataType: 'u16' as DataType,
  wordOrder: 'ABCD' as WordOrder,
  /** Library packet being edited (null = a new, unsaved frame). */
  editingId: null as string | null,
  packetName: '',
});

/**
 * Defaults overlaid with whatever of `raw` still fits the schema (same key, same kind of value).
 * Used when a form is restored or a custom protocol was edited, so stale keys never leak in.
 */
export function normalizeRaw(
  schema: FieldsSchema,
  raw: Record<string, unknown> | undefined,
): RawFields {
  const out = defaultRaw(schema);
  for (const [k, def] of Object.entries(out)) {
    const v = raw?.[k];
    if (typeof v === typeof def) out[k] = v as string | boolean;
  }
  return out;
}

/** Show another protocol's form (its previous contents are restored). */
export function switchProtocol(id: string): void {
  const next = getProtocol(id);
  if (!next || id === builder.protocolId) return;
  builder.raws[builder.protocolId] = { ...builder.raw };
  builder.protocolId = id;
  builder.raw = normalizeRaw(next.fieldsSchema, builder.raws[id]);
  builder.editingId = null;
  builder.packetName = '';
  builder.result = null;
}
