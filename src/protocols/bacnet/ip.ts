import {
  FieldError,
  type FieldSpan,
  type FieldsSchema,
  type ParsedFrame,
  type ProtocolPlugin,
} from '../types';
import { MESSAGES, bacnetFieldsSchema, buildService, describeNpduApdu } from './index';

export const BACNET_IP_ID = 'bacnet-ip';

/** The usual BACnet/IP UDP port (0xBAC0). */
export const BACNET_PORT = 47808;
/** Bytes the bridge puts in front of every datagram: the peer's IPv4 address (4) and UDP port (2). */
export const ENVELOPE = 6;
const BVLC_TYPE = 0x81;

export const BVLC_FUNCTIONS: Record<number, string> = {
  0x00: 'BVLC-Result',
  0x01: 'Write-Broadcast-Distribution-Table',
  0x02: 'Read-Broadcast-Distribution-Table',
  0x03: 'Read-Broadcast-Distribution-Table-Ack',
  0x04: 'Forwarded-NPDU',
  0x05: 'Register-Foreign-Device',
  0x06: 'Read-Foreign-Device-Table',
  0x07: 'Read-Foreign-Device-Table-Ack',
  0x08: 'Delete-Foreign-Device-Table-Entry',
  0x09: 'Distribute-Broadcast-To-Network',
  0x0a: 'Original-Unicast-NPDU',
  0x0b: 'Original-Broadcast-NPDU',
};

const u16 = (b: Uint8Array, i: number) => (b[i]! << 8) | b[i + 1]!;

/** `a.b.c.d` or `a.b.c.d:port` → 6 bytes. Empty means "the bridge's default address" (all zeros). */
export function addressBytes(text: string): number[] {
  const t = text.trim();
  if (!t) return [0, 0, 0, 0, 0, 0];
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?::(\d{1,5}))?$/.exec(t);
  const octets = m ? [m[1], m[2], m[3], m[4]].map(Number) : [];
  const port = m?.[5] === undefined ? BACNET_PORT : Number(m[5]);
  if (!m || octets.some((o) => o > 255) || port < 1 || port > 65535) {
    throw new FieldError(
      'address',
      'Use an IPv4 address such as 192.168.1.50 or 192.168.1.50:47808',
    );
  }
  return [...octets, port >> 8, port & 0xff];
}

/** 6 bytes → `a.b.c.d:port`; all zeros → `default`. */
export function formatAddress(b: Uint8Array, at = 0): string {
  if (b.length < at + 6) return '?';
  if (b.slice(at, at + 6).every((x) => x === 0)) return 'default';
  return `${b[at]}.${b[at + 1]}.${b[at + 2]}.${b[at + 3]}:${u16(b, at + 4)}`;
}

/** Wrap NPDU + APDU in a BVLC header and the bridge's address envelope. */
export function wrapBvlc(address: number[], fn: number, npdu: ArrayLike<number>): Uint8Array {
  const len = 4 + npdu.length;
  const out = new Uint8Array(ENVELOPE + len);
  out.set(address, 0);
  out[6] = BVLC_TYPE;
  out[7] = fn;
  out[8] = len >> 8;
  out[9] = len & 0xff;
  out.set(npdu, 10);
  return out;
}

const shown = new Set([
  'message',
  'lowLimit',
  'highLimit',
  'deviceInstance',
  'vendorId',
  'objectType',
  'objectInstance',
  'property',
  'arrayIndex',
  'value',
  'priority',
  'invokeId',
  'data',
  'expectReply',
]);
const properties: FieldsSchema['properties'] = {
  address: {
    type: 'string',
    title: 'Peer address',
    description:
      'IPv4 address of the device, with an optional port (default 47808). Empty = the bridge default (--udp-send), a broadcast for Who-Is.',
    'x-placeholder': '192.168.1.50:47808',
    maxLength: 21,
  },
};
for (const [k, v] of Object.entries(bacnetFieldsSchema.properties)) {
  if (shown.has(k)) properties[k] = v;
}
properties.message = {
  ...bacnetFieldsSchema.properties.message!,
  minimum: 4,
  default: 4,
  'x-options': MESSAGES.filter((m) => m.value >= 4).map((m) => ({
    value: m.value,
    label: m.label,
  })),
};
properties.broadcast = {
  type: 'boolean',
  title: 'Send as broadcast',
  default: false,
  description: 'Original-Broadcast-NPDU instead of Original-Unicast-NPDU, for custom data.',
  'x-showWhen': { message: [10] },
};

export const fieldsSchema: FieldsSchema = { type: 'object', properties };

export function build(f: Record<string, unknown>): Uint8Array {
  const raw = f.message === undefined || f.message === '' ? 4 : Number(f.message);
  if (!Number.isInteger(raw) || raw < 4 || raw > 10) {
    throw new FieldError('message', 'message must be 4–10');
  }
  const address = addressBytes(typeof f.address === 'string' ? f.address : '');
  const service = buildService(f, raw);
  // Who-Is and I-Am are broadcasts; a typed address makes them unicast
  const broadcastKind = raw >= 4 && raw <= 6 ? true : raw === 10 && f.broadcast === true;
  const anywhere = address.every((x) => x === 0);
  return wrapBvlc(address, broadcastKind && anywhere ? 0x0b : 0x0a, service.data);
}

const bad = (reason: string, extra: Partial<ParsedFrame> = {}): ParsedFrame => ({
  valid: false,
  integrityOk: false,
  reason,
  kind: 'unknown',
  summary: `Not a BACnet/IP message: ${reason}`,
  fields: {},
  spans: [],
  ...extra,
});

/** What is wrong with the BVLC header, or null. */
function problem(frame: Uint8Array): string | null {
  if (frame.length < ENVELOPE + 4) return `too short (${frame.length} bytes)`;
  if (frame[6] !== BVLC_TYPE) {
    return `starts with 0x${frame[6]!.toString(16).toUpperCase().padStart(2, '0')}, BACnet/IP uses 0x81`;
  }
  const len = u16(frame, 8);
  if (len !== frame.length - ENVELOPE) {
    return `length field says ${len} but ${frame.length - ENVELOPE} bytes follow`;
  }
  return null;
}

export function checkIntegrity(frame: Uint8Array): boolean {
  return problem(frame) === null;
}

export function parse(frame: Uint8Array): ParsedFrame {
  try {
    const why = problem(frame);
    if (why) return bad(why);
    const fn = frame[7]!;
    const fnName =
      BVLC_FUNCTIONS[fn] ?? `function 0x${fn.toString(16).toUpperCase().padStart(2, '0')}`;
    const address = formatAddress(frame);
    const spans: FieldSpan[] = [
      { start: 0, end: 6, name: 'Peer address', value: address },
      { start: 6, end: 7, name: 'BVLC type', value: '0x81 (BACnet/IP)' },
      {
        start: 7,
        end: 8,
        name: 'BVLC function',
        value: `0x${fn.toString(16).toUpperCase().padStart(2, '0')} (${fnName})`,
      },
      { start: 8, end: 10, name: 'BVLC length', value: String(u16(frame, 8)) },
    ];
    const fields: Record<string, unknown> = { function: fn, functionName: fnName, address };
    let summary = `${fnName}${address === 'default' ? '' : ` ${address}`}`;
    let npduAt = -1;
    if (fn === 0x0a || fn === 0x0b || fn === 0x09) npduAt = 10;
    else if (fn === 0x04 && frame.length >= 16) {
      npduAt = 16;
      const origin = formatAddress(frame, 10);
      fields.origin = origin;
      spans.push({ start: 10, end: 16, name: 'Original source', value: origin });
      summary += ` from ${origin}`;
    } else if (fn === 0x00 && frame.length >= 12) {
      const code = u16(frame, 10);
      fields.result = code;
      spans.push({
        start: 10,
        end: 12,
        name: 'Result code',
        value:
          code === 0
            ? '0 (success)'
            : `0x${code.toString(16).toUpperCase().padStart(4, '0')} (NAK)`,
      });
      summary +=
        code === 0 ? ': success' : `: NAK 0x${code.toString(16).toUpperCase().padStart(4, '0')}`;
    } else if (frame.length > 10) {
      spans.push({
        start: 10,
        end: frame.length,
        name: 'Data',
        value: `${frame.length - 10} bytes`,
      });
    }
    if (npduAt >= 0 && frame.length > npduAt) {
      summary += describeNpduApdu(frame.subarray(npduAt), npduAt, fields, spans);
    }
    return {
      valid: true,
      integrityOk: true,
      kind: fields.isResponse === true || fn === 0x00 ? 'response' : 'request',
      summary,
      fields,
      spans: spans.sort((a, b) => a.start - b.start),
    };
  } catch (e) {
    return bad(`parser error: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Only a confirmed request (ReadProperty, WriteProperty…) is answered; Who-Is gets many answers instead. */
const expectsResponse = (req: ParsedFrame): boolean =>
  req.fields.apduType === 'Confirmed-Request' && req.fields.function === 0x0a;

/** The answer carries our invoke id, and comes from the device we asked (when we named one). */
function pair(req: ParsedFrame, res: ParsedFrame): boolean {
  if (res.fields.isResponse !== true || res.fields.invokeId !== req.fields.invokeId) return false;
  return req.fields.address === 'default' || req.fields.address === res.fields.address;
}

export function expectedResponseLength(buf: Uint8Array): number | null | 'unknown' {
  if (buf.length < ENVELOPE + 4) return null;
  if (buf[6] !== BVLC_TYPE) return 'unknown';
  const len = u16(buf, 8);
  return len < 4 ? 'unknown' : ENVELOPE + len;
}

export const bacnetIp: ProtocolPlugin = {
  id: BACNET_IP_ID,
  label: 'BACnet/IP',
  framing: 'fixed',
  fieldsSchema,
  build,
  parse,
  checkIntegrity,
  expectsResponse,
  pair,
  gapThresholdMs: () => 0,
  expectedResponseLength,
};
