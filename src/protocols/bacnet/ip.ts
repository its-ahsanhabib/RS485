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

export const BVLC_RESULTS: Record<number, string> = {
  0x0000: 'success',
  0x0010: 'Write-Broadcast-Distribution-Table NAK',
  0x0020: 'Read-Broadcast-Distribution-Table NAK',
  0x0030: 'Register-Foreign-Device NAK',
  0x0040: 'Read-Foreign-Device-Table NAK',
  0x0050: 'Delete-Foreign-Device-Table-Entry NAK',
  0x0060: 'Distribute-Broadcast-To-Network NAK',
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
/** Messages only BACnet/IP has: a foreign device talking to a BBMD (BACnet Broadcast Management Device). */
const REGISTER = 11;
const WHO_IS_VIA_BBMD = 12;
properties.message = {
  ...bacnetFieldsSchema.properties.message!,
  minimum: 4,
  maximum: WHO_IS_VIA_BBMD,
  default: 4,
  'x-options': [
    ...MESSAGES.filter((m) => m.value >= 4).map((m) => ({ value: m.value, label: m.label })),
    { value: REGISTER, label: 'BBMD: Register as a foreign device' },
    { value: WHO_IS_VIA_BBMD, label: 'BBMD: Who-Is through the BBMD' },
  ],
};
for (const k of ['lowLimit', 'highLimit']) {
  const p = properties[k];
  if (p) properties[k] = { ...p, 'x-showWhen': { message: [5, WHO_IS_VIA_BBMD] } };
}
properties.ttl = {
  type: 'integer',
  title: 'Time to live (seconds)',
  minimum: 1,
  maximum: 65535,
  default: 300,
  description: 'How long the BBMD keeps forwarding broadcasts to you after this registration.',
  'x-showWhen': { message: [REGISTER] },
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
  if (!Number.isInteger(raw) || raw < 4 || raw > WHO_IS_VIA_BBMD) {
    throw new FieldError('message', `message must be 4–${WHO_IS_VIA_BBMD}`);
  }
  const address = addressBytes(typeof f.address === 'string' ? f.address : '');
  if (raw === REGISTER) {
    const v = f.ttl === undefined || f.ttl === '' ? 300 : Number(f.ttl);
    if (!Number.isInteger(v) || v < 1 || v > 65535) {
      throw new FieldError('ttl', 'Time to live must be 1–65535 seconds');
    }
    const body = Uint8Array.of(v >> 8, v & 0xff);
    return wrapBvlc(address, 0x05, body);
  }
  if (raw === WHO_IS_VIA_BBMD) {
    const lo = f.lowLimit === undefined || f.lowLimit === '' ? 0 : Number(f.lowLimit);
    const hi = f.highLimit === undefined || f.highLimit === '' ? 4194303 : Number(f.highLimit);
    const ranged = lo !== 0 || hi !== 4194303;
    const service = buildService({ ...f, lowLimit: lo, highLimit: hi }, ranged ? 5 : 4);
    return wrapBvlc(address, 0x09, service.data);
  }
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
      const hexCode = `0x${code.toString(16).toUpperCase().padStart(4, '0')}`;
      const meaning = BVLC_RESULTS[code] ?? (code === 0 ? 'success' : 'NAK');
      spans.push({
        start: 10,
        end: 12,
        name: 'Result code',
        value: code === 0 ? '0 (success)' : `${hexCode} (${meaning})`,
      });
      summary += code === 0 ? ': success' : `: ${meaning} (${hexCode})`;
    } else if (fn === 0x05 && frame.length >= 12) {
      const ttl = u16(frame, 10);
      fields.ttl = ttl;
      spans.push({ start: 10, end: 12, name: 'Time to live', value: `${ttl} s` });
      summary += `: time to live ${ttl} s`;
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
  (req.fields.apduType === 'Confirmed-Request' && req.fields.function === 0x0a) ||
  req.fields.function === 0x05;

/** The answer carries our invoke id, and comes from the device we asked (when we named one). */
function pair(req: ParsedFrame, res: ParsedFrame): boolean {
  // a registration is answered by a BVLC-Result from the BBMD
  if (req.fields.function === 0x05) {
    return (
      res.fields.function === 0x00 &&
      (req.fields.address === 'default' || req.fields.address === res.fields.address)
    );
  }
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
