import { LengthFinder, type Probe } from '../../framing/frameFinder';
import { BVLC_FUNCTIONS, checkIntegrity, parse } from '../../protocols/bacnet/ip';
import type { ParsedFrame } from '../../protocols/types';
import type { Analysis } from './analyzer';
import type { SnifferProtocol } from './snifferProtocols';

const MAX_PENDING = 64;

/** A datagram from the bridge: 6 bytes of peer address, then a BVLC message with its own length. */
export function probeBvlc(buf: Uint8Array): Probe {
  if (buf.length < 10) return { kind: 'need-more' };
  if (buf[6] !== 0x81) return { kind: 'garbage' };
  const len = (buf[8]! << 8) | buf[9]!;
  if (len < 4) return { kind: 'garbage' };
  if (buf.length < 6 + len) return { kind: 'need-more' };
  return { kind: 'frame', length: 6 + len, crcOk: true };
}

/**
 * BACnet/IP as the bridge delivers it. Who-Is and I-Am are shown as they are; a confirmed request is paired
 * with its answer by invoke id.
 */
export const bacnetIpSniffer: SnifferProtocol = {
  id: 'bacnet-ip',
  label: 'BACnet/IP',
  description:
    'Datagrams from the bridge (UDP mode): BVLC, NPDU and APDU decoded; answers paired by invoke id',
  captureProtocolId: 'bacnet-ip',
  columns: { address: 'Host', function: 'BVLC' },
  usesGap: false,
  createFinder: (c) => new LengthFinder({ ...c, probe: probeBvlc }),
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
            summary: `Not a BACnet/IP datagram (${bytes.length} bytes)`,
          };
        }
        const parsed = parse(bytes);
        const base = {
          slave: bytes[3]!, // last octet of the peer's IPv4 address
          fc: bytes[7]!,
          summary: parsed.summary,
          fields: parsed.fields,
        };
        const invoke = parsed.fields.invokeId;
        if (parsed.fields.isResponse === true && typeof invoke === 'number') {
          const req = pending.get(invoke);
          if (req) pending.delete(invoke);
          return {
            ...base,
            kind:
              parsed.fields.apduType === 'Error' ||
              parsed.fields.apduType === 'Reject' ||
              parsed.fields.apduType === 'Abort'
                ? 'exception'
                : 'response',
            pairN: req ? req.n : null,
            orphan: !req,
          };
        }
        if (parsed.fields.apduType === 'Confirmed-Request' && typeof invoke === 'number') {
          pending.set(invoke, { n, parsed });
          if (pending.size > MAX_PENDING) pending.delete(pending.keys().next().value as number);
        }
        return {
          ...base,
          kind: parsed.kind === 'response' ? 'response' : 'request',
          pairN: null,
          orphan: false,
        };
      },
    };
  },
  checkIntegrity,
  inspect: (bytes) => parse(bytes),
  functionLabel: (code) => BVLC_FUNCTIONS[code] ?? `function ${code}`,
};
