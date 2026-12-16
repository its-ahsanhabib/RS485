import { parseHex } from '../../util/hex';
import {
  FieldError,
  type FieldSpan,
  type FieldsSchema,
  type ParsedFrame,
  type ProtocolPlugin,
} from '../types';
import {
  appEnumerated,
  appObjectId,
  appReal,
  appUnsigned,
  ctxObjectId,
  ctxUnsigned,
  NETWORK_MESSAGES,
  OBJECT_TYPES,
  parseApdu,
  parseNpdu,
  PROPERTIES,
} from './apdu';
import {
  buildMstpFrame,
  frameTypeName,
  hasValidMstpCrcs,
  parseMstpFrame,
  probeMstpFrame,
} from './mstp';

export const BACNET_ID = 'bacnet-mstp';

const GLOBAL_NPDU = [0x01, 0x20, 0xff, 0xff, 0x00, 0xff]; // global broadcast, hop count 255
const LOCAL_NPDU_REPLY = [0x01, 0x04]; // expecting reply

interface Message {
  value: number;
  label: string;
}
export const MESSAGES: readonly Message[] = [
  { value: 0, label: 'MS/TP: Token' },
  { value: 1, label: 'MS/TP: Poll For Master' },
  { value: 2, label: 'MS/TP: Reply To Poll For Master' },
  { value: 3, label: 'MS/TP: Test Request' },
  { value: 4, label: 'Who-Is (all devices)' },
  { value: 5, label: 'Who-Is (device range)' },
  { value: 6, label: 'I-Am' },
  { value: 7, label: 'ReadProperty' },
  { value: 8, label: 'WriteProperty (real)' },
  { value: 9, label: 'WriteProperty (enumerated)' },
  { value: 10, label: 'Custom NPDU + APDU (hex)…' },
];
const IDS = (...v: number[]) => v;

const opts = (m: Record<number, string>) =>
  Object.entries(m).map(([v, label]) => ({ value: Number(v), label }));

export const bacnetFieldsSchema: FieldsSchema = {
  type: 'object',
  properties: {
    dest: {
      type: 'integer',
      title: 'Destination MAC',
      minimum: 0,
      maximum: 255,
      default: 255,
      description: '0–127 are masters, 128–254 slaves, 255 = broadcast.',
    },
    src: { type: 'integer', title: 'Source MAC', minimum: 0, maximum: 254, default: 1 },
    message: {
      type: 'integer',
      title: 'Message',
      minimum: 0,
      maximum: 10,
      default: 4,
      'x-options': MESSAGES.map((m) => ({ value: m.value, label: m.label })),
    },
    lowLimit: {
      type: 'integer',
      title: 'Device instance, low',
      minimum: 0,
      maximum: 4194303,
      default: 0,
      'x-showWhen': { message: IDS(5) },
    },
    highLimit: {
      type: 'integer',
      title: 'Device instance, high',
      minimum: 0,
      maximum: 4194303,
      default: 4194303,
      'x-showWhen': { message: IDS(5) },
    },
    deviceInstance: {
      type: 'integer',
      title: 'Device instance',
      minimum: 0,
      maximum: 4194303,
      default: 1001,
      'x-showWhen': { message: IDS(6) },
    },
    vendorId: {
      type: 'integer',
      title: 'Vendor ID',
      minimum: 0,
      maximum: 65535,
      default: 15,
      'x-showWhen': { message: IDS(6) },
    },
    objectType: {
      type: 'integer',
      title: 'Object type',
      minimum: 0,
      maximum: 1023,
      default: 8,
      'x-options': opts(OBJECT_TYPES),
      'x-showWhen': { message: IDS(7, 8, 9) },
    },
    objectInstance: {
      type: 'integer',
      title: 'Object instance',
      minimum: 0,
      maximum: 4194303,
      default: 1001,
      'x-showWhen': { message: IDS(7, 8, 9) },
    },
    property: {
      type: 'integer',
      title: 'Property',
      minimum: 0,
      maximum: 4194303,
      default: 77,
      'x-options': opts(PROPERTIES),
      'x-showWhen': { message: IDS(7, 8, 9) },
    },
    arrayIndex: {
      type: 'integer',
      title: 'Array index (-1 = whole property)',
      minimum: -1,
      maximum: 4194303,
      default: -1,
      description:
        'Read one element of an array property. For the object-list, 0 is the number of objects and 1, 2, 3… are the objects.',
      'x-showWhen': { message: IDS(7) },
    },
    value: { type: 'number', title: 'Value', default: 0, 'x-showWhen': { message: IDS(8, 9) } },
    priority: {
      type: 'integer',
      title: 'Priority (1–16, 0 = none)',
      minimum: 0,
      maximum: 16,
      default: 0,
      'x-showWhen': { message: IDS(8, 9) },
    },
    invokeId: {
      type: 'integer',
      title: 'Invoke ID',
      minimum: 0,
      maximum: 255,
      default: 0,
      description: 'The device echoes it in its answer. Use a new value for each request.',
      'x-showWhen': { message: IDS(7, 8, 9) },
    },
    data: {
      type: 'string',
      title: 'Data (hex)',
      'x-format': 'hex',
      default: '01 00 10 08',
      description: 'NPDU + APDU bytes for message 10; the test data for a Test Request.',
      'x-showWhen': { message: IDS(3, 10) },
    },
    expectReply: {
      type: 'boolean',
      title: 'Data expects a reply',
      default: false,
      description: 'Frame type 5 instead of 6, for custom data.',
      'x-showWhen': { message: IDS(10) },
    },
  },
};

const int = (f: Record<string, unknown>, k: string, lo: number, hi: number, d: number): number => {
  const v = f[k] === undefined || f[k] === '' ? d : Number(f[k]);
  if (!Number.isInteger(v) || v < lo || v > hi) throw new FieldError(k, `${k} must be ${lo}–${hi}`);
  return v;
};

const hexData = (f: Record<string, unknown>): number[] => {
  const r = parseHex(String(f.data ?? ''));
  if (r.error) throw new FieldError('data', r.error);
  return [...r.bytes];
};

export const bacnetInt = int;

/**
 * NPDU + APDU bytes for the application messages (4 Who-Is … 10 custom), shared by MS/TP and BACnet/IP.
 * `expectReply` says whether the message is a confirmed request.
 */
export function buildService(
  f: Record<string, unknown>,
  message: number,
): { data: number[]; expectReply: boolean } {
  const prop = () => ({
    t: int(f, 'objectType', 0, 1023, 8),
    i: int(f, 'objectInstance', 0, 4194303, 1001),
    p: int(f, 'property', 0, 4194303, 77),
    invoke: int(f, 'invokeId', 0, 255, 0),
    index: int(f, 'arrayIndex', -1, 4194303, -1),
  });
  switch (message) {
    case 4:
      return { data: [...GLOBAL_NPDU, 0x10, 0x08], expectReply: false };
    case 5: {
      const lo = int(f, 'lowLimit', 0, 4194303, 0);
      const hi = int(f, 'highLimit', 0, 4194303, 4194303);
      if (lo > hi) throw new FieldError('lowLimit', 'Low limit is above the high limit');
      return {
        data: [...GLOBAL_NPDU, 0x10, 0x08, ...ctxUnsigned(0, lo), ...ctxUnsigned(1, hi)],
        expectReply: false,
      };
    }
    case 6:
      return {
        data: [
          ...GLOBAL_NPDU,
          0x10,
          0x00,
          ...appObjectId(8, int(f, 'deviceInstance', 0, 4194303, 1001)),
          ...appUnsigned(1476),
          ...appEnumerated(3),
          ...appUnsigned(int(f, 'vendorId', 0, 65535, 15)),
        ],
        expectReply: false,
      };
    case 7: {
      const { t, i, p, invoke, index } = prop();
      return {
        data: [
          ...LOCAL_NPDU_REPLY,
          0x00,
          0x05,
          invoke,
          0x0c,
          ...ctxObjectId(0, t, i),
          ...ctxUnsigned(1, p),
          ...(index >= 0 ? ctxUnsigned(2, index) : []),
        ],
        expectReply: true,
      };
    }
    case 8:
    case 9: {
      const { t, i, p, invoke } = prop();
      const value = Number(f.value ?? 0);
      if (!Number.isFinite(value)) throw new FieldError('value', 'value must be a number');
      if (message === 9 && (!Number.isInteger(value) || value < 0))
        throw new FieldError('value', 'An enumerated value is a whole number ≥ 0');
      const prio = int(f, 'priority', 0, 16, 0);
      return {
        data: [
          ...LOCAL_NPDU_REPLY,
          0x00,
          0x05,
          invoke,
          0x0f,
          ...ctxObjectId(0, t, i),
          ...ctxUnsigned(1, p),
          0x3e,
          ...(message === 8 ? appReal(value) : appEnumerated(value)),
          0x3f,
          ...(prio ? ctxUnsigned(4, prio) : []),
        ],
        expectReply: true,
      };
    }
    default:
      return { data: hexData(f), expectReply: f.expectReply === true };
  }
}

function build(f: Record<string, unknown>): Uint8Array {
  const dest = int(f, 'dest', 0, 255, 255);
  const src = int(f, 'src', 0, 254, 1);
  const message = int(f, 'message', 0, 10, 4);
  const frame = (type: number, data?: number[]) =>
    buildMstpFrame({ type, dest, src, data: data ? Uint8Array.from(data) : undefined });
  switch (message) {
    case 0:
      return frame(0);
    case 1:
      return frame(1);
    case 2:
      return frame(2);
    case 3:
      return frame(3, hexData(f));
    default: {
      const s = buildService(f, message);
      // frame type 6 (no reply expected) for unconfirmed, 5 for confirmed requests
      return frame(s.expectReply ? 5 : 6, s.data);
    }
  }
}

const bad = (reason: string, extra: Partial<ParsedFrame> = {}): ParsedFrame => ({
  valid: false,
  integrityOk: false,
  reason,
  kind: 'unknown',
  summary: reason,
  fields: {},
  spans: [],
  ...extra,
});

/**
 * Decode the NPDU and APDU in `data` (which starts at byte `base` of the whole frame): fills `fields` and
 * `spans`, returns the text to add to the summary (`": Who-Is all devices"`).
 */
export function describeNpduApdu(
  data: Uint8Array,
  base: number,
  fields: Record<string, unknown>,
  spans: FieldSpan[],
): string {
  const npdu = parseNpdu(data);
  if (!npdu) return ': malformed NPDU';
  if (npdu.networkMessage) {
    const name = NETWORK_MESSAGES[npdu.messageType ?? -1] ?? `network message ${npdu.messageType}`;
    fields.networkMessage = name;
    return `: ${name}`;
  }
  fields.expectingReply = npdu.expectingReply;
  const apdu = parseApdu(data, npdu.at);
  if (!apdu) return ': malformed APDU';
  Object.assign(fields, { apduType: apdu.typeName, service: apdu.serviceName, ...apdu.fields });
  if (apdu.invokeId !== null) fields.invokeId = apdu.invokeId;
  if (apdu.type >= 2) fields.isResponse = true;
  spans.push({
    start: base,
    end: base + npdu.at,
    name: 'NPDU',
    value: `version ${npdu.version}${npdu.dest ? `, to network ${npdu.dest.network}` : ''}`,
  });
  spans.push({
    start: base + npdu.at,
    end: base + data.length,
    name: 'APDU',
    value: apdu.serviceName ? `${apdu.typeName}, ${apdu.serviceName}` : apdu.typeName,
  });
  return `: ${apdu.serviceName ?? apdu.typeName}${apdu.invokeId !== null ? ` (invoke ${apdu.invokeId})` : ''}${apdu.text ? ' ' + apdu.text : ''}`;
}

function parse(frame: Uint8Array): ParsedFrame {
  const p = parseMstpFrame(frame);
  if (frame.length < 8 || frame[0] !== 0x55 || frame[1] !== 0xff)
    return bad(p.reason ?? 'Not an MS/TP frame');
  const typeName = frameTypeName(p.type);
  const spans: FieldSpan[] = [
    { start: 0, end: 2, name: 'Preamble', value: '55 FF' },
    { start: 2, end: 3, name: 'Frame type', value: `${p.type} (${typeName})` },
    {
      start: 3,
      end: 4,
      name: 'Destination',
      value: p.dest === 255 ? '255 (broadcast)' : String(p.dest),
    },
    { start: 4, end: 5, name: 'Source', value: String(p.src) },
    { start: 5, end: 7, name: 'Data length', value: String((frame[5]! << 8) | frame[6]!) },
    { start: 7, end: 8, name: 'Header CRC', value: p.headerCrcOk ? 'ok' : 'BAD' },
  ];
  const fields: Record<string, unknown> = { type: p.type, typeName, dest: p.dest, src: p.src };
  if (!p.ok) return bad(p.reason ?? 'Damaged frame', { fields, spans, integrityOk: false });
  const dl = p.data.length;
  if (dl) {
    spans.push({ start: 8, end: 8 + dl, name: 'Data', value: `${dl} bytes` });
    spans.push({
      start: 8 + dl,
      end: 10 + dl,
      name: 'Data CRC',
      value: p.dataCrcOk ? 'ok' : 'BAD',
    });
  }
  let summary = `${typeName} ${p.src} → ${p.dest === 255 ? 'broadcast' : p.dest}`;
  if ((p.type === 5 || p.type === 6) && dl) {
    summary += describeNpduApdu(p.data, 8, fields, spans);
  }
  const kind: ParsedFrame['kind'] =
    [2, 4, 7].includes(p.type) || fields.isResponse ? 'response' : 'request';
  return {
    valid: p.dataCrcOk,
    integrityOk: p.headerCrcOk && p.dataCrcOk,
    reason: p.dataCrcOk ? undefined : p.reason,
    kind,
    summary,
    fields,
    spans,
  };
}

export const bacnetMstp: ProtocolPlugin = {
  id: BACNET_ID,
  label: 'BACnet MS/TP',
  framing: 'delimiter',
  fieldsSchema: bacnetFieldsSchema,
  build,
  parse,
  checkIntegrity: hasValidMstpCrcs,
  expectsResponse(req) {
    const t = Number(req.fields.type);
    return [1, 3, 5].includes(t) && req.fields.dest !== 255;
  },
  pair(req, res) {
    if (res.fields.src !== req.fields.dest || res.fields.dest !== req.fields.src) return false;
    const rt = Number(res.fields.type);
    switch (Number(req.fields.type)) {
      case 1:
        return rt === 2;
      case 3:
        return rt === 4;
      case 5:
        return (
          rt === 7 ||
          ((rt === 5 || rt === 6) &&
            res.fields.invokeId === req.fields.invokeId &&
            res.fields.isResponse === true)
        );
      default:
        return false;
    }
  },
  expectedResponseLength(buf) {
    const pr = probeMstpFrame(buf);
    return pr.kind === 'frame' ? pr.length : pr.kind === 'need-more' ? null : 'unknown';
  },
};
