import { app, persistUi } from '../../app/state.svelte';
import { getProtocol } from '../../protocols/registry';
import { rawFromFields } from '../../protocols/schemaForm';
import type { Packet } from '../../store/types';
import { builder, switchProtocol } from './state.svelte';

/** A packet can be edited in the builder when its protocol is known (built in or custom). */
export const canEditInBuilder = (p: Packet): boolean => !!getProtocol(p.protocol);

/** Load a library packet into the builder form and switch to it. */
export function loadPacketIntoBuilder(p: Packet): boolean {
  const plugin = getProtocol(p.protocol);
  if (!plugin) return false;
  switchProtocol(p.protocol);
  builder.raw = rawFromFields(plugin.fieldsSchema, p.fields);
  builder.editingId = p.id;
  builder.packetName = p.name;
  builder.result = null;
  app.mode = 'builder';
  persistUi();
  return true;
}
