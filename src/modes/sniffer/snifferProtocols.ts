import { profibusSniffer } from './profibusSniffer';
import { bacnetSniffer } from './bacnetSniffer';
import { dnp3Sniffer } from './dnp3Sniffer';
import { bacnetIpSniffer } from './bacnetIpSniffer';
import { modbusTcpSniffer } from './modbusTcpSniffer';
import { hasValidCrc16Modbus } from '../../crc/crc16modbus';
import { GapFinder, type FinderConfig, type FrameFinder } from '../../framing/frameFinder';
import { ModbusRtuFinder } from '../../framing/modbusRtuFinder';
import { functionName, modbusRtu } from '../../protocols/modbusRtu';
import type { ParsedFrame } from '../../protocols/types';
import { FrameAnalyzer, type Analysis } from './analyzer';

/** Classifies and pairs frames. One instance per sniffing session. */
export interface SnifferAnalyzer {
  analyze(n: number, bytes: Uint8Array, crcOk: boolean): Analysis;
  reset?(): void;
}

/**
 * Everything the Sniffer needs to understand one protocol: how to find frames in the byte stream,
 * how to classify and pair them, how to check a stored frame again when replaying a capture, and
 * (optionally) how to decode one for the inspector.
 */
export interface SnifferProtocol {
  /** Selection id (also the key of the registry). */
  id: string;
  label: string;
  /** What this protocol is, for the picker. */
  description: string;
  /** The `protocol` stored on frames in a saved capture. */
  captureProtocolId: string;
  /** Column titles for the table and filters. */
  columns: { address: string; function: string };
  /** Frames are found by silence, so the gap settings (minimum gap, slack) apply. */
  usesGap: boolean;
  createFinder(config: FinderConfig): FrameFinder;
  createAnalyzer(): SnifferAnalyzer;
  /** Is a stored frame's checksum good? Used when a saved capture is replayed. */
  checkIntegrity(bytes: Uint8Array): boolean;
  /** Decode a frame for the inspector. `request` is the bytes of the paired request, if any. */
  inspect?(
    bytes: Uint8Array,
    kind: Analysis['kind'],
    request: Uint8Array | null,
  ): ParsedFrame | null;
  /** Name of a function code, for the filter list and tooltips. */
  functionLabel?(code: number): string;
}

// ---- built-in: Modbus RTU --------------------------------------------------------------------------

export const modbusRtuSniffer: SnifferProtocol = {
  id: 'modbus-rtu',
  label: 'Modbus RTU',
  description: 'Silence between frames, CRC-16, requests paired with responses',
  captureProtocolId: 'modbus-rtu',
  columns: { address: 'Slave', function: 'FC' },
  usesGap: true,
  createFinder: (c) => new ModbusRtuFinder(c),
  createAnalyzer: () => new FrameAnalyzer(),
  checkIntegrity: hasValidCrc16Modbus,
  inspect(bytes, kind, request) {
    const reqParsed = request ? modbusRtu.parse(request, { direction: 'request' }) : null;
    if (kind === 'unknown')
      return bytes.length >= 4 ? modbusRtu.parse(bytes, { direction: 'unknown' }) : null;
    return modbusRtu.parse(bytes, {
      direction: kind === 'request' ? 'request' : 'response',
      request: reqParsed,
    });
  },
  functionLabel: functionName,
};

// ---- built-in: raw frames by silence -----------------------------------------------------------------

const hexHead = (b: Uint8Array) =>
  [...b.subarray(0, 12)].map((x) => x.toString(16).toUpperCase().padStart(2, '0')).join(' ') +
  (b.length > 12 ? ' …' : '');

/** Any protocol: group the bytes by pauses and show them. No checksum, no decoding. */
export const rawGapSniffer: SnifferProtocol = {
  id: 'raw-gap',
  label: 'Raw frames (by silence)',
  description: 'Any protocol: bytes grouped by pauses, shown as hex, no decoding',
  captureProtocolId: 'raw',
  columns: { address: 'Addr', function: 'Func' },
  usesGap: true,
  createFinder: (c) => new GapFinder(c),
  createAnalyzer: () => ({
    analyze: (_n, bytes) => ({
      kind: 'unknown',
      slave: null,
      fc: null,
      summary: `${bytes.length} byte${bytes.length === 1 ? '' : 's'}: ${hexHead(bytes)}`,
      pairN: null,
      orphan: false,
      fields: null,
    }),
  }),
  checkIntegrity: () => true,
};

// ---- registry ----------------------------------------------------------------------------------------

const registry = new Map<string, SnifferProtocol>();

export function registerSnifferProtocol(p: SnifferProtocol): void {
  registry.set(p.id, p);
}
export function unregisterSnifferProtocol(id: string): void {
  registry.delete(id);
}
export function getSnifferProtocol(id: string): SnifferProtocol | undefined {
  return registry.get(id);
}
export function listSnifferProtocols(): SnifferProtocol[] {
  return [...registry.values()];
}
/** The protocol that wrote a capture's frames (their `protocol` field); undefined if unknown. */
export function snifferProtocolForCapture(
  captureProtocolId: string | undefined,
): SnifferProtocol | undefined {
  if (!captureProtocolId) return registry.get('modbus-rtu'); // captures from before the picker are Modbus RTU
  return [...registry.values()].find((p) => p.captureProtocolId === captureProtocolId);
}

registerSnifferProtocol(modbusRtuSniffer);
registerSnifferProtocol(modbusTcpSniffer);
registerSnifferProtocol(rawGapSniffer);
registerSnifferProtocol(dnp3Sniffer);
registerSnifferProtocol(bacnetSniffer);
registerSnifferProtocol(bacnetIpSniffer);
registerSnifferProtocol(profibusSniffer);
