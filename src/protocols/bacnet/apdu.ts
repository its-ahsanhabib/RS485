/** BACnet network layer (NPDU) and application layer (APDU), ASHRAE 135 clauses 6 and 20. */

export const OBJECT_TYPES: Record<number, string> = {
  0: 'analog-input',
  1: 'analog-output',
  2: 'analog-value',
  3: 'binary-input',
  4: 'binary-output',
  5: 'binary-value',
  6: 'calendar',
  7: 'command',
  8: 'device',
  9: 'event-enrollment',
  10: 'file',
  11: 'group',
  12: 'loop',
  13: 'multi-state-input',
  14: 'multi-state-output',
  15: 'notification-class',
  16: 'program',
  17: 'schedule',
  18: 'averaging',
  19: 'multi-state-value',
  20: 'trend-log',
  21: 'life-safety-point',
  22: 'life-safety-zone',
  23: 'accumulator',
  24: 'pulse-converter',
  25: 'event-log',
  26: 'global-group',
  27: 'trend-log-multiple',
  28: 'load-control',
  29: 'structured-view',
  30: 'access-door',
};
export const PROPERTIES: Record<number, string> = {
  8: 'all',
  12: 'application-software-version',
  28: 'description',
  36: 'event-state',
  44: 'firmware-revision',
  62: 'max-apdu-length-accepted',
  70: 'model-name',
  75: 'object-identifier',
  76: 'object-list',
  77: 'object-name',
  79: 'object-type',
  81: 'out-of-service',
  85: 'present-value',
  87: 'priority-array',
  98: 'protocol-version',
  103: 'reliability',
  107: 'segmentation-supported',
  111: 'status-flags',
  112: 'system-status',
  117: 'units',
  120: 'vendor-identifier',
  121: 'vendor-name',
  139: 'protocol-revision',
};
export const UNCONFIRMED_SERVICES: Record<number, string> = {
  0: 'I-Am',
  1: 'I-Have',
  2: 'UnconfirmedCOVNotification',
  3: 'UnconfirmedEventNotification',
  4: 'UnconfirmedPrivateTransfer',
  5: 'UnconfirmedTextMessage',
  6: 'TimeSynchronization',
  7: 'Who-Has',
  8: 'Who-Is',
  9: 'UTCTimeSynchronization',
  10: 'WriteGroup',
};
export const CONFIRMED_SERVICES: Record<number, string> = {
  0: 'AcknowledgeAlarm',
  1: 'ConfirmedCOVNotification',
  2: 'ConfirmedEventNotification',
  3: 'GetAlarmSummary',
  4: 'GetEnrollmentSummary',
  5: 'SubscribeCOV',
  6: 'AtomicReadFile',
  7: 'AtomicWriteFile',
  8: 'AddListElement',
  9: 'RemoveListElement',
  10: 'CreateObject',
  11: 'DeleteObject',
  12: 'ReadProperty',
  13: 'ReadPropertyConditional',
  14: 'ReadPropertyMultiple',
  15: 'WriteProperty',
  16: 'WritePropertyMultiple',
  17: 'DeviceCommunicationControl',
  18: 'ConfirmedPrivateTransfer',
  19: 'ConfirmedTextMessage',
  20: 'ReinitializeDevice',
  26: 'ReadRange',
  27: 'LifeSafetyOperation',
  28: 'SubscribeCOVProperty',
  29: 'GetEventInformation',
};
export const APDU_TYPES = [
  'Confirmed-Request',
  'Unconfirmed-Request',
  'Simple-ACK',
  'Complex-ACK',
  'Segment-ACK',
  'Error',
  'Reject',
  'Abort',
];
export const NETWORK_MESSAGES: Record<number, string> = {
  0: 'Who-Is-Router-To-Network',
  1: 'I-Am-Router-To-Network',
  2: 'I-Could-Be-Router-To-Network',
  3: 'Reject-Message-To-Network',
  4: 'Router-Busy-To-Network',
  5: 'Router-Available-To-Network',
  6: 'Initialize-Routing-Table',
  7: 'Initialize-Routing-Table-Ack',
  8: 'Establish-Connection-To-Network',
  9: 'Disconnect-Connection-To-Network',
};

export const objectTypeName = (t: number) => OBJECT_TYPES[t] ?? `object-type-${t}`;
export const propertyName = (p: number) => PROPERTIES[p] ?? `property-${p}`;
export const objectIdText = (v: number) => `${objectTypeName(v >>> 22)},${v & 0x3fffff}`;
export const makeObjectId = (type: number, instance: number) =>
  ((type << 22) | (instance & 0x3fffff)) >>> 0;

// ---- tags ----------------------------------------------------------------------------------------------

export interface Tag {
  number: number;
  /** Context-specific (as opposed to application) tag. */
  context: boolean;
  kind: 'data' | 'open' | 'close';
  /** Data length (for `data`), or the boolean value for application tag 1. */
  length: number;
  /** Offset of the first data byte. */
  at: number;
  /** Offset after the tag and its data. */
  end: number;
}

export function readTag(b: Uint8Array, p: number): Tag | null {
  if (p >= b.length) return null;
  const first = b[p]!;
  let q = p + 1;
  let number = first >> 4;
  if (number === 15) {
    if (q >= b.length) return null;
    number = b[q++]!;
  }
  const context = !!(first & 0x08);
  const lvt = first & 0x07;
  if (context && lvt === 6) return { number, context, kind: 'open', length: 0, at: q, end: q };
  if (context && lvt === 7) return { number, context, kind: 'close', length: 0, at: q, end: q };
  let length = lvt;
  if (lvt === 5) {
    if (q >= b.length) return null;
    length = b[q++]!;
    if (length === 254) {
      if (q + 2 > b.length) return null;
      length = (b[q]! << 8) | b[q + 1]!;
      q += 2;
    } else if (length === 255) {
      if (q + 4 > b.length) return null;
      length = ((b[q]! << 24) | (b[q + 1]! << 16) | (b[q + 2]! << 8) | b[q + 3]!) >>> 0;
      q += 4;
    }
  }
  const isBool = !context && number === 1;
  const end = isBool ? q : q + length;
  if (end > b.length) return null;
  return { number, context, kind: 'data', length, at: q, end };
}

const uint = (b: Uint8Array, at: number, len: number) => {
  let v = 0;
  for (let i = 0; i < len; i++) v = v * 256 + b[at + i]!;
  return v;
};
const sint = (b: Uint8Array, at: number, len: number) => {
  const v = uint(b, at, len);
  return len > 0 && v >= 2 ** (8 * len - 1) ? v - 2 ** (8 * len) : v;
};

/** The value of an application-tagged item as text. */
export function appValue(b: Uint8Array, t: Tag): string {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  switch (t.number) {
    case 0:
      return 'null';
    case 1:
      return t.length ? 'true' : 'false';
    case 2:
      return String(uint(b, t.at, t.length));
    case 3:
      return String(sint(b, t.at, t.length));
    case 4:
      return t.length === 4 ? String(Math.round(dv.getFloat32(t.at) * 1e4) / 1e4) : '?';
    case 5:
      return t.length === 8 ? String(dv.getFloat64(t.at)) : '?';
    case 6:
      return [...b.subarray(t.at, t.end)].map((x) => x.toString(16).padStart(2, '0')).join('');
    case 7: {
      const enc = b[t.at]; // 0 = UTF-8, others rarely used
      const bytes = b.subarray(t.at + 1, t.end);
      return JSON.stringify(
        enc === 0 || enc === undefined
          ? new TextDecoder().decode(bytes)
          : [...bytes].map((c) => String.fromCharCode(c)).join(''),
      );
    }
    case 8:
      return `bits(${(t.length - 1) * 8 - (b[t.at] ?? 0)})`;
    case 9:
      return String(uint(b, t.at, t.length));
    case 10:
      return `${1900 + (b[t.at] ?? 0)}-${b[t.at + 1]}-${b[t.at + 2]}`;
    case 11:
      return `${b[t.at]}:${String(b[t.at + 1]).padStart(2, '0')}:${String(b[t.at + 2]).padStart(2, '0')}`;
    case 12:
      return t.length === 4 ? objectIdText(uint(b, t.at, 4)) : '?';
    default:
      return `tag${t.number}`;
  }
}

/** Walk the tags in [from, to) and show them compactly: `[0]=…`, `{ … }` for opening/closing pairs. */
export function renderTags(b: Uint8Array, from: number, to = b.length, depth = 0): string {
  const out: string[] = [];
  let p = from;
  while (p < to && depth < 8) {
    const t = readTag(b, p);
    if (!t || t.end > to) {
      out.push('…malformed');
      break;
    }
    if (t.kind === 'open') {
      out.push(`[${t.number}]{`);
    } else if (t.kind === 'close') {
      out.push('}');
    } else if (t.context) {
      out.push(`[${t.number}]=${t.length <= 4 ? uint(b, t.at, t.length) : `${t.length} bytes`}`);
    } else {
      out.push(appValue(b, t));
    }
    p = t.end;
  }
  return out.join(' ');
}

// ---- NPDU ----------------------------------------------------------------------------------------------

export interface Npdu {
  version: number;
  networkMessage: boolean;
  expectingReply: boolean;
  priority: number;
  dest: { network: number; address: string } | null;
  source: { network: number; address: string } | null;
  hopCount: number | null;
  /** Network message type, when `networkMessage`. */
  messageType: number | null;
  /** Offset of the APDU (or the message body). */
  at: number;
}

const hexs = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');

export function parseNpdu(b: Uint8Array): Npdu | null {
  if (b.length < 2) return null;
  const control = b[1]!;
  let p = 2;
  let dest: Npdu['dest'] = null;
  let source: Npdu['source'] = null;
  if (control & 0x20) {
    if (p + 3 > b.length) return null;
    const len = b[p + 2]!;
    if (p + 3 + len > b.length) return null;
    dest = {
      network: (b[p]! << 8) | b[p + 1]!,
      address: len ? hexs(b.subarray(p + 3, p + 3 + len)) : 'broadcast',
    };
    p += 3 + len;
  }
  if (control & 0x08) {
    if (p + 3 > b.length) return null;
    const len = b[p + 2]!;
    if (p + 3 + len > b.length) return null;
    source = { network: (b[p]! << 8) | b[p + 1]!, address: hexs(b.subarray(p + 3, p + 3 + len)) };
    p += 3 + len;
  }
  let hopCount: number | null = null;
  if (control & 0x20) {
    if (p >= b.length) return null;
    hopCount = b[p++]!;
  }
  let messageType: number | null = null;
  if (control & 0x80) {
    if (p >= b.length) return null;
    messageType = b[p++]!;
  }
  return {
    version: b[0]!,
    networkMessage: !!(control & 0x80),
    expectingReply: !!(control & 0x04),
    priority: control & 3,
    dest,
    source,
    hopCount,
    messageType,
    at: p,
  };
}

// ---- APDU ----------------------------------------------------------------------------------------------

export interface Apdu {
  type: number;
  typeName: string;
  invokeId: number | null;
  service: number | null;
  serviceName: string | null;
  segmented: boolean;
  /** Human-readable service parameters. */
  text: string;
  /** Decoded fields for the inspector / capture. */
  fields: Record<string, unknown>;
}

/** Decode `Who-Is`, `I-Am`, `ReadProperty` and its ACK, `WriteProperty` precisely; others as raw tags. */
function service(
  kind: 'conf' | 'unconf' | 'ack',
  svc: number,
  b: Uint8Array,
  p: number,
): { text: string; fields: Record<string, unknown> } {
  const fields: Record<string, unknown> = {};
  const ctxUint = (t: Tag | null, n: number) =>
    t && t.context && t.kind === 'data' && t.number === n ? uint(b, t.at, t.length) : null;
  if (kind === 'unconf' && svc === 8) {
    // Who-Is: optional [0] low, [1] high
    const lo = readTag(b, p);
    const hi = lo ? readTag(b, lo.end) : null;
    const low = ctxUint(lo, 0);
    const high = ctxUint(hi, 1);
    if (low !== null && high !== null) {
      Object.assign(fields, { lowLimit: low, highLimit: high });
      return { text: `devices ${low}..${high}`, fields };
    }
    return { text: 'all devices', fields };
  }
  if (kind === 'unconf' && svc === 0) {
    const t1 = readTag(b, p);
    const t2 = t1 ? readTag(b, t1.end) : null;
    const t3 = t2 ? readTag(b, t2.end) : null;
    const t4 = t3 ? readTag(b, t3.end) : null;
    if (t1 && !t1.context && t1.number === 12 && t2 && t3 && t4) {
      const dev = objectIdText(uint(b, t1.at, 4));
      Object.assign(fields, {
        device: dev,
        maxApdu: uint(b, t2.at, t2.length),
        segmentation: uint(b, t3.at, t3.length),
        vendorId: uint(b, t4.at, t4.length),
      });
      return { text: `${dev}, max APDU ${fields.maxApdu}, vendor ${fields.vendorId}`, fields };
    }
  }
  if ((kind === 'conf' || kind === 'ack') && (svc === 12 || svc === 15)) {
    const o = readTag(b, p);
    const pr = o ? readTag(b, o.end) : null;
    if (o && pr && o.context && o.number === 0 && o.length === 4 && pr.context && pr.number === 1) {
      const obj = objectIdText(uint(b, o.at, 4));
      const prop = propertyName(uint(b, pr.at, pr.length));
      Object.assign(fields, { object: obj, property: prop });
      let q = pr.end;
      const idx = readTag(b, q);
      if (idx && idx.context && idx.number === 2 && idx.kind === 'data') {
        fields.arrayIndex = uint(b, idx.at, idx.length);
        q = idx.end;
      }
      const open = readTag(b, q);
      let value = '';
      if (open && open.kind === 'open' && open.number === 3) {
        let depth = 1;
        let e = open.end;
        for (let t = readTag(b, e); t; t = readTag(b, e)) {
          if (t.kind === 'open') depth++;
          if (t.kind === 'close' && --depth === 0) break;
          e = t.end;
        }
        value = renderTags(b, open.end, e);
      }
      if (value) fields.value = value;
      return {
        text: `${obj} ${prop}${fields.arrayIndex !== undefined ? `[${fields.arrayIndex}]` : ''}${value ? ' = ' + String(fields.value) : ''}`,
        fields,
      };
    }
  }
  const raw = renderTags(b, p);
  if (raw) fields.parameters = raw;
  return { text: raw, fields };
}

/** The error class and code of an Error PDU (two enumerated values), when they are there. */
function errorFields(b: Uint8Array, p: number): Record<string, unknown> {
  const c = readTag(b, p);
  const e = c ? readTag(b, c.end) : null;
  if (!c || !e || c.context || e.context || c.number !== 9 || e.number !== 9) return {};
  return { errorClass: uint(b, c.at, c.length), errorCode: uint(b, e.at, e.length) };
}

export function parseApdu(b: Uint8Array, at: number): Apdu | null {
  if (at >= b.length) return null;
  const first = b[at]!;
  const type = first >> 4;
  const typeName = APDU_TYPES[type] ?? `APDU type ${type}`;
  const base = {
    type,
    typeName,
    segmented: false,
    invokeId: null as number | null,
    service: null as number | null,
    serviceName: null as string | null,
  };
  const done = (a: Partial<Apdu> & { text: string; fields: Record<string, unknown> }): Apdu => ({
    ...base,
    ...a,
  });
  switch (type) {
    case 0: {
      if (at + 3 > b.length) return null;
      const seg = !!(first & 0x08);
      let p = at + 3;
      const invokeId = b[at + 2]!;
      if (seg) p += 2;
      if (p >= b.length) return null;
      const svc = b[p]!;
      const d = service('conf', svc, b, p + 1);
      return done({
        invokeId,
        service: svc,
        serviceName: CONFIRMED_SERVICES[svc] ?? `service ${svc}`,
        segmented: seg,
        ...d,
        fields: { invokeId, ...d.fields },
      });
    }
    case 1: {
      if (at + 2 > b.length) return null;
      const svc = b[at + 1]!;
      const d = service('unconf', svc, b, at + 2);
      return done({
        service: svc,
        serviceName: UNCONFIRMED_SERVICES[svc] ?? `service ${svc}`,
        ...d,
      });
    }
    case 2: {
      if (at + 3 > b.length) return null;
      const svc = b[at + 2]!;
      return done({
        invokeId: b[at + 1]!,
        service: svc,
        serviceName: CONFIRMED_SERVICES[svc] ?? `service ${svc}`,
        text: '',
        fields: { invokeId: b[at + 1]! },
      });
    }
    case 3: {
      if (at + 3 > b.length) return null;
      const seg = !!(first & 0x08);
      const invokeId = b[at + 1]!;
      let p = at + 2;
      if (seg) p += 2;
      if (p >= b.length) return null;
      const svc = b[p]!;
      const d = service('ack', svc, b, p + 1);
      return done({
        invokeId,
        service: svc,
        serviceName: CONFIRMED_SERVICES[svc] ?? `service ${svc}`,
        segmented: seg,
        ...d,
        fields: { invokeId, ...d.fields },
      });
    }
    case 4:
      return at + 2 <= b.length
        ? done({ invokeId: b[at + 1]!, text: '', fields: { invokeId: b[at + 1]! } })
        : null;
    case 5: {
      if (at + 3 > b.length) return null;
      const svc = b[at + 2]!;
      return done({
        invokeId: b[at + 1]!,
        service: svc,
        serviceName: CONFIRMED_SERVICES[svc] ?? `service ${svc}`,
        text: renderTags(b, at + 3),
        fields: { invokeId: b[at + 1]!, ...errorFields(b, at + 3) },
      });
    }
    case 6:
    case 7:
      return at + 3 <= b.length
        ? done({
            invokeId: b[at + 1]!,
            text: `reason ${b[at + 2]}`,
            fields: { invokeId: b[at + 1]!, reason: b[at + 2]! },
          })
        : null;
    default:
      return done({ text: '', fields: {} });
  }
}

// ---- encoding ------------------------------------------------------------------------------------------

export const ctxUnsigned = (n: number, v: number): number[] => {
  const len = v > 0xffffff ? 4 : v > 0xffff ? 3 : v > 0xff ? 2 : 1;
  return [
    (n << 4) | 0x08 | len,
    ...Array.from({ length: len }, (_, i) => (v / 2 ** (8 * (len - 1 - i))) & 0xff),
  ];
};
export const ctxObjectId = (n: number, type: number, instance: number): number[] => {
  const id = makeObjectId(type, instance);
  return [(n << 4) | 0x0c, (id >>> 24) & 0xff, (id >>> 16) & 0xff, (id >>> 8) & 0xff, id & 0xff];
};
export const appUnsigned = (v: number): number[] => {
  const c = ctxUnsigned(0, v);
  c[0] = 0x20 | (c[0]! & 7);
  return c;
};
export const appEnumerated = (v: number): number[] => {
  const c = appUnsigned(v);
  c[0] = 0x90 | (c[0]! & 7);
  return c;
};
export const appObjectId = (type: number, instance: number): number[] => {
  const c = ctxObjectId(0, type, instance);
  c[0] = 0xc4;
  return c;
};
export const appReal = (v: number): number[] => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setFloat32(0, v);
  return [0x44, ...b];
};
