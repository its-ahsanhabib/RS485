import { app, persistUi } from '../../app/state.svelte';
import { getProtocol } from '../../protocols/registry';
import { modbusRtu } from '../../protocols/modbusRtu';
import { rawFromFields } from '../../protocols/schemaForm';
import type { Packet } from '../../store/types';
import { builder } from './state.svelte';

/** The builder currently edits Modbus RTU frames; other protocols join in phase 7. */
export const canEditInBuilder = (p: Packet): boolean =>
  p.protocol === modbusRtu.id && !!getProtocol(p.protocol);

/** Load a library packet into the builder form and switch to it. */
export function loadPacketIntoBuilder(p: Packet): boolean {
  if (!canEditInBuilder(p)) return false;
  builder.raw = rawFromFields(modbusRtu.fieldsSchema, p.fields);
  builder.editingId = p.id;
  builder.packetName = p.name;
  builder.result = null;
  app.mode = 'builder';
  persistUi();
  return true;
}
