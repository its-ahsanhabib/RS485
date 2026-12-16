import { appendChecksum } from '../crc';
import { modbusRtu } from './modbusRtu';
import {
  FieldError,
  type FieldSpan,
  type FieldsSchema,
  type ParseContext,
  type ParsedFrame,
  type ProtocolPlugin,
} from './types';

export const MODBUS_TCP_ID = 'modbus-tcp';

/** MBAP header: transaction id (2), protocol id (2, always 0), length (2: unit id + PDU), then the unit id. */
export const MBAP_HEADER = 7;
/** The length field counts the unit id and the PDU (at most 1 + 253). */
const MAX_LENGTH_FIELD = 254;

export const fieldsSchema: FieldsSchema = {
  type: 'object',
  properties: {
    transaction: {
      type: 'integer',
      title: 'Transaction id',
      description: 'Echoed by the server so a reply can be matched to its request (0–65535)',
      minimum: 0,
      maximum: 65535,
      default: 1,
    },
    ...modbusRtu.fieldsSchema.properties,
    slave: {
      ...modbusRtu.fieldsSchema.properties.slave!,
      title: 'Unit id',
      description: 'Addresses a device behind a gateway; most plain TCP devices accept 0, 1 or 255',
    },
  },
};

const u16 = (b: Uint8Array, i: number) => (b[i]! << 8) | b[i + 1]!;
const hex4 = (n: number) => `0x${n.toString(16).toUpperCase().padStart(4, '0')}`;

/** Unit id + PDU as the equivalent RTU frame (with a freshly computed CRC). */
const toRtu = (frame: Uint8Array): Uint8Array =>
  appendChecksum(frame.subarray(MBAP_HEADER - 1), 'crc16-modbus');

/** Put an MBAP header in front of `unit id + PDU` (an RTU frame without its CRC). */
export function wrapMbap(transaction: number, unitAndPdu: Uint8Array): Uint8Array {
  const out = new Uint8Array(6 + unitAndPdu.length);
  out[0] = transaction >> 8;
  out[1] = transaction & 0xff;
  // bytes 2–3: protocol id 0
  out[4] = unitAndPdu.length >> 8;
  out[5] = unitAndPdu.length & 0xff;
  out.set(unitAndPdu, 6);
  return out;
}

export function build(fields: Record<string, unknown>): Uint8Array {
  const t = fields.transaction === undefined ? 1 : fields.transaction;
  if (typeof t !== 'number' || !Number.isInteger(t) || t < 0 || t > 65535) {
    throw new FieldError('transaction', 'Transaction id must be 0–65535');
  }
  const rtu = modbusRtu.build(fields);
  return wrapMbap(t, rtu.subarray(0, rtu.length - 2));
}

/** What is wrong with the header, or `null` if it is consistent. */
function headerProblem(frame: Uint8Array): string | null {
  if (frame.length < MBAP_HEADER + 1) {
    return `Too short for Modbus TCP (${frame.length} bytes, at least ${MBAP_HEADER + 1})`;
  }
  const pid = u16(frame, 2);
  if (pid !== 0) return `Protocol id is ${hex4(pid)}, Modbus uses 0`;
  const len = u16(frame, 4);
  if (len > MAX_LENGTH_FIELD) return `Length field ${len} is more than ${MAX_LENGTH_FIELD}`;
  if (len !== frame.length - 6) {
    return `Length field says ${len} but ${frame.length - 6} byte${frame.length - 6 === 1 ? '' : 's'} follow`;
  }
  return null;
}

const invalid = (frame: Uint8Array, reason: string): ParsedFrame => ({
  valid: false,
  integrityOk: false,
  reason,
  kind: 'unknown',
  summary: `Not a Modbus TCP frame: ${reason}`,
  fields: {},
  spans: [],
});

/**
 * Parse by turning the frame into the equivalent RTU frame and reusing that parser, so the decoded
 * fields are identical (`slave`, `fc`, `start`, `count`, `registers`…) plus `transaction`. Byte
 * spans are moved past the 6-byte header.
 */
export function parse(frame: Uint8Array, ctx: ParseContext = {}): ParsedFrame {
  try {
    const problem = headerProblem(frame);
    if (problem) return invalid(frame, problem);
    const p = modbusRtu.parse(toRtu(frame), ctx);
    const t = u16(frame, 0);
    const spans: FieldSpan[] = [
      { start: 0, end: 2, name: 'transaction', value: String(t) },
      { start: 2, end: 4, name: 'protocol', value: '0' },
      { start: 4, end: 6, name: 'length', value: String(u16(frame, 4)) },
    ];
    for (const s of p.spans) {
      if (s.name === 'crc') continue;
      spans.push({
        ...s,
        name: s.name === 'slave' ? 'unit' : s.name,
        start: s.start + 6,
        end: s.end + 6,
      });
    }
    return {
      valid: p.valid,
      integrityOk: true,
      reason: p.reason,
      kind: p.kind,
      summary: p.summary,
      fields: { ...p.fields, transaction: t },
      spans: spans.sort((a, b) => a.start - b.start),
    };
  } catch (e) {
    return invalid(frame, `Parser error: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** There is no checksum (TCP has its own); "intact" means the header is consistent. */
export function checkIntegrity(frame: Uint8Array): boolean {
  return headerProblem(frame) === null;
}

/** Same transaction id and unit id, and the reply is for the same function. */
export function pair(req: ParsedFrame, res: ParsedFrame): boolean {
  return (
    typeof req.fields.transaction === 'number' &&
    req.fields.transaction === res.fields.transaction &&
    !!modbusRtu.pair?.(req, res)
  );
}

/** The header says how long the message is, so no silence is needed to find its end. */
export function expectedResponseLength(buf: Uint8Array): number | null | 'unknown' {
  if (buf.length < 6) return null;
  if (u16(buf, 2) !== 0) return 'unknown';
  const len = u16(buf, 4);
  if (len < 2 || len > MAX_LENGTH_FIELD) return 'unknown';
  return 6 + len;
}

export const modbusTcp: ProtocolPlugin = {
  id: MODBUS_TCP_ID,
  label: 'Modbus TCP',
  framing: 'fixed',
  fieldsSchema,
  build,
  parse,
  checkIntegrity,
  pair,
  expectsResponse: modbusRtu.expectsResponse, // unit 0 is a broadcast, as in RTU
  gapThresholdMs: () => 0,
  expectedResponseLength,
};
