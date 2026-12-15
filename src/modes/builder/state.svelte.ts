import { defaultRaw, type RawFields } from '../../protocols/schemaForm';
import { modbusRtu } from '../../protocols/modbusRtu';
import type { ExchangeResult } from '../../protocols/exchange';
import type { DataType, WordOrder } from '../../decode/dataTypes';

/** Builder state lives here (not in the component) so it survives switching modes. */
export const builder = $state({
  raw: defaultRaw(modbusRtu.fieldsSchema) as RawFields,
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
