import { LengthFinder, type Probe } from '../../framing/frameFinder';
import { functionName } from '../../protocols/modbusRtu';
import { checkIntegrity, parse } from '../../protocols/modbusTcp';
import type { ParsedFrame } from '../../protocols/types';
import type { Analysis } from './analyzer';
import type { SnifferProtocol } from './snifferProtocols';

const MAX_PENDING = 64;

/** Where does a Modbus TCP message start and end? The MBAP length field says. */
export function probeMbap(buf: Uint8Array): Probe {
  if (buf.length < 6) return { kind: 'need-more' };
  const pid = (buf[2]! << 8) | buf[3]!;
  const len = (buf[4]! << 8) | buf[5]!;
  if (pid !== 0 || len < 2 || len > 254) return { kind: 'garbage' };
  if (buf.length < 6 + len) return { kind: 'need-more' };
  return { kind: 'frame', length: 6 + len, crcOk: true };
}

/**
 * Modbus TCP: frames are found by the MBAP length, and a response is paired with its request by the
 * transaction id (so several requests may be in flight at once).
 */
export const modbusTcpSniffer: SnifferProtocol = {
  id: 'modbus-tcp',
  label: 'Modbus TCP',
  description: 'Found by the MBAP length field; no checksum; replies paired by transaction id',
  captureProtocolId: 'modbus-tcp',
  columns: { address: 'Unit', function: 'FC' },
  usesGap: false,
  createFinder: (c) => new LengthFinder({ ...c, probe: probeMbap }),
  createAnalyzer() {
    const pending = new Map<number, { n: number; parsed: ParsedFrame }>();
    return {
      reset: () => pending.clear(),
      analyze(n, bytes, crcOk): Analysis {
        const none = { slave: null, fc: null, pairN: null, orphan: false, fields: null };
        if (!crcOk || !checkIntegrity(bytes)) {
          return {
            ...none,
            kind: 'unknown',
            summary: `Not a Modbus TCP message (${bytes.length} bytes)`,
          };
        }
        const tid = (bytes[0]! << 8) | bytes[1]!;
        const unit = bytes[6]!;
        const fc = bytes[7]!;
        const pend = pending.get(tid);
        // a function with the exception bit is always an answer; a known transaction id means a reply
        const guess = parse(bytes, { direction: 'unknown' });
        const isResponse = !!pend || (fc & 0x80) !== 0 || guess.kind === 'response';
        if (!isResponse) {
          const parsed = parse(bytes, { direction: 'request' });
          pending.set(tid, { n, parsed });
          if (pending.size > MAX_PENDING) pending.delete(pending.keys().next().value as number);
          return {
            kind: 'request',
            slave: unit,
            fc,
            summary: parsed.summary,
            pairN: null,
            orphan: false,
            fields: parsed.fields,
          };
        }
        const parsed = parse(bytes, { direction: 'response', request: pend?.parsed ?? null });
        if (pend) pending.delete(tid);
        return {
          kind: parsed.kind === 'exception' ? 'exception' : 'response',
          slave: unit,
          fc,
          summary: pend ? parsed.summary : `${parsed.summary} (no matching request seen)`,
          pairN: pend ? pend.n : null,
          orphan: !pend,
          fields: parsed.fields,
        };
      },
    };
  },
  checkIntegrity,
  inspect(bytes, kind, request) {
    const req = request ? parse(request, { direction: 'request' }) : null;
    if (kind === 'unknown') return parse(bytes, { direction: 'unknown' });
    return parse(bytes, { direction: kind === 'request' ? 'request' : 'response', request: req });
  },
  functionLabel: functionName,
};
