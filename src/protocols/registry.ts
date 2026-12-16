import { profibusDp } from './profibus';
import { bacnetMstp } from './bacnet';
import { bacnetIp } from './bacnet/ip';
import { dnp3 } from './dnp3';
import { modbusAscii } from './modbusAscii';
import { modbusRtu } from './modbusRtu';
import { modbusTcp } from './modbusTcp';
import { pelcoD, pelcoP } from './pelcoD';
import type { ProtocolPlugin } from './types';

const plugins = new Map<string, ProtocolPlugin>();

/** Add a protocol. Re-registering an id replaces it (used by custom protocols in phase 7). */
export function registerProtocol(plugin: ProtocolPlugin): void {
  plugins.set(plugin.id, plugin);
}

export function unregisterProtocol(id: string): void {
  plugins.delete(id);
}

export function getProtocol(id: string): ProtocolPlugin | undefined {
  return plugins.get(id);
}

export function listProtocols(): ProtocolPlugin[] {
  return [...plugins.values()];
}

// Built-in protocols: one line each. See docs/PROTOCOL_PLUGINS.md.
registerProtocol(modbusRtu);
registerProtocol(modbusAscii);
registerProtocol(modbusTcp);
registerProtocol(pelcoD);
registerProtocol(pelcoP);
registerProtocol(dnp3);
registerProtocol(bacnetMstp);
registerProtocol(bacnetIp);
registerProtocol(profibusDp);
