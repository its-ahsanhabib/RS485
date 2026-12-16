import { crc8, sum8, xor8 } from '../crc/checksum8';
import { crc16Ccitt } from '../crc/crc16ccitt';
import { crc16Modbus } from '../crc/crc16modbus';
import { findDelimitedFrame } from '../framing/delimiterFramer';
import { concatBytes, formatHex, parseHex } from '../util/hex';
import {
  FieldError,
  type FieldSpan,
  type FieldsSchema,
  type ParseContext,
  type ParsedFrame,
  type PropSchema,
  type ProtocolPlugin,
} from './types';

export type CustomChecksumType = 'none' | 'sum8' | 'xor8' | 'crc16-modbus' | 'crc16-ccitt' | 'crc8';
export type CustomFieldType = 'uint' | 'int' | 'float' | 'ascii' | 'bytes';
export type Endian = 'big' | 'little';

export interface CustomFieldDef {
  name: string;
  /** Position in the whole frame (the header counts). */
  offset: number;
  /** Bytes. */
  length: number;
  type: CustomFieldType;
  /** Byte order of numbers. Default big. */
  endian?: Endian;
  label?: string;
  description?: string;
  default?: number | string;
  min?: number;
  max?: number;
  options?: Array<{ value: number; label: string }>;
}

export interface CustomProtocolDef {
  id: string;
  name: string;
  description?: string;
  framing: {
    type: 'fixed' | 'delimiter' | 'gap';
    /** Total frame length in bytes (fixed framing only). */
    length?: number;
    /** Silence that ends a frame (gap framing). */
    gapMs?: number;
  };
  /** Constant bytes at the start of every frame, hex. For delimiter framing this is the start delimiter. */
  header?: string;
  fields: CustomFieldDef[];
  checksum?: {
    type: CustomChecksumType;
    /** First byte covered (default 0 = the whole frame before the checksum). */
    from?: number;
    /** Byte order of a 16-bit checksum. Default: little for crc16-modbus, big for crc16-ccitt. */
    endian?: Endian;
  };
  /** Constant bytes after the checksum, hex. For delimiter framing this is the end delimiter (required). */
  footer?: string;
  /** Set false for one-way protocols: the exchange won't wait for an answer. */
  response?: boolean;
}

export const BUILTIN_IDS: readonly string[] = [
  'modbus-rtu',
  'modbus-ascii',
  'modbus-tcp',
  'pelco-d',
  'pelco-p',
  'dnp3',
  'bacnet-mstp',
  'bacnet-ip',
  'profibus-dp',
];
export const MAX_FRAME = 1024;
export const CHECKSUM_TYPES: readonly CustomChecksumType[] = [
  'none',
  'sum8',
  'xor8',
  'crc16-modbus',
  'crc16-ccitt',
  'crc8',
];

export const checksumLength = (t: CustomChecksumType | undefined): number =>
  t === 'sum8' || t === 'xor8' || t === 'crc8'
    ? 1
    : t === 'crc16-modbus' || t === 'crc16-ccitt'
      ? 2
      : 0;

const defaultEndian = (t: CustomChecksumType | undefined): Endian =>
  t === 'crc16-ccitt' ? 'big' : 'little';

/** The checksum bytes for `data`. */
export function computeChecksum(
  type: CustomChecksumType | undefined,
  data: Uint8Array,
  endian?: Endian,
): Uint8Array {
  const e = endian ?? defaultEndian(type);
  const two = (v: number) =>
    e === 'big' ? Uint8Array.of(v >> 8, v & 0xff) : Uint8Array.of(v & 0xff, v >> 8);
  switch (type) {
    case 'sum8':
      return Uint8Array.of(sum8(data));
    case 'xor8':
      return Uint8Array.of(xor8(data));
    case 'crc8':
      return Uint8Array.of(crc8(data));
    case 'crc16-modbus':
      return two(crc16Modbus(data));
    case 'crc16-ccitt':
      return two(crc16Ccitt(data));
    default:
      return new Uint8Array(0);
  }
}

// ---- layout ------------------------------------------------------------------------------------

interface Layout {
  header: Uint8Array;
  footer: Uint8Array;
  cksLen: number;
  cksFrom: number;
  /** Bytes before the checksum (header + fields + reserved). */
  payloadLen: number;
  totalLen: number;
}

const hexBytes = (s: string | undefined): Uint8Array | null => {
  if (s === undefined || s.trim() === '') return new Uint8Array(0);
  const r = parseHex(s);
  return r.error ? null : r.bytes;
};

function layoutOf(def: CustomProtocolDef): Layout | null {
  const header = hexBytes(def.header);
  const footer = hexBytes(def.footer);
  if (!header || !footer) return null;
  const cksLen = checksumLength(def.checksum?.type);
  const fieldEnd = Math.max(0, ...def.fields.map((f) => f.offset + f.length));
  const minPayload = Math.max(header.length, fieldEnd);
  const payloadLen =
    def.framing.type === 'fixed' && typeof def.framing.length === 'number'
      ? def.framing.length - cksLen - footer.length
      : minPayload;
  return {
    header,
    footer,
    cksLen,
    cksFrom: def.checksum?.from ?? 0,
    payloadLen,
    totalLen: payloadLen + cksLen + footer.length,
  };
}

// ---- validation --------------------------------------------------------------------------------

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ID_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

/** Integer range of a numeric field. */
export function fieldRange(f: Pick<CustomFieldDef, 'type' | 'length'>): [number, number] | null {
  if (f.type === 'uint') return [0, 2 ** (8 * f.length) - 1];
  if (f.type === 'int') return [-(2 ** (8 * f.length - 1)), 2 ** (8 * f.length - 1) - 1];
  return null;
}

/**
 * Meaning-level problems with a definition (structure is checked separately by the JSON Schema):
 * overlapping or out-of-range fields, impossible lengths, bad hex, defaults outside their range.
 * Never throws.
 */
export function validateCustomDefinition(input: unknown): string[] {
  const out: string[] = [];
  if (!input || typeof input !== 'object') return ['The definition must be an object'];
  const def = input as Partial<CustomProtocolDef>;
  if (typeof def.id !== 'string' || !ID_RE.test(def.id))
    out.push('id must be 2–40 characters: lower-case letters, digits and "-"');
  else if (BUILTIN_IDS.includes(def.id))
    out.push(`id "${def.id}" is a built-in protocol; choose another`);
  if (typeof def.name !== 'string' || def.name.trim() === '') out.push('name is required');
  if (!def.framing || typeof def.framing !== 'object') return [...out, 'framing is required'];
  if (!Array.isArray(def.fields)) return [...out, 'fields must be a list'];

  const header = hexBytes(def.header);
  const footer = hexBytes(def.footer);
  if (!header) out.push('header is not valid hex (example: "AA 55")');
  if (!footer) out.push('footer is not valid hex (example: "0D 0A")');
  const cks = def.checksum?.type;
  if (cks !== undefined && !CHECKSUM_TYPES.includes(cks))
    out.push(`checksum.type must be one of ${CHECKSUM_TYPES.join(', ')}`);
  const type = def.framing.type;
  if (type === 'fixed') {
    if (!isInt(def.framing.length) || def.framing.length < 1)
      out.push('framing.length (total bytes) is required for fixed framing');
  } else if (type === 'delimiter') {
    if (footer && footer.length === 0)
      out.push('delimiter framing needs a footer (the end delimiter), e.g. "0D 0A"');
  } else if (type !== 'gap') out.push('framing.type must be fixed, delimiter or gap');

  const names = new Set<string>();
  def.fields.forEach((f, i) => {
    const w = `field ${i + 1}${typeof f?.name === 'string' ? ` "${f.name}"` : ''}`;
    if (!f || typeof f !== 'object') return void out.push(`${w}: must be an object`);
    if (typeof f.name !== 'string' || !NAME_RE.test(f.name))
      out.push(`${w}: name must be letters, digits and "_" and not start with a digit`);
    else if (names.has(f.name)) out.push(`${w}: duplicate name`);
    else names.add(f.name);
    if (!isInt(f.offset) || f.offset < 0) out.push(`${w}: offset must be a whole number ≥ 0`);
    if (!isInt(f.length) || f.length < 1) out.push(`${w}: length must be a whole number ≥ 1`);
    if (!['uint', 'int', 'float', 'ascii', 'bytes'].includes(f.type))
      return void out.push(`${w}: type must be uint, int, float, ascii or bytes`);
    if ((f.type === 'uint' || f.type === 'int') && isInt(f.length) && f.length > 6)
      out.push(`${w}: ${f.type} can be at most 6 bytes`);
    if (f.type === 'float' && f.length !== 4 && f.length !== 8)
      out.push(`${w}: a float is 4 or 8 bytes`);
    const range = isInt(f.length) ? fieldRange(f as CustomFieldDef) : null;
    if (f.min !== undefined && typeof f.min !== 'number') out.push(`${w}: min must be a number`);
    if (f.max !== undefined && typeof f.max !== 'number') out.push(`${w}: max must be a number`);
    if (range && typeof f.min === 'number' && f.min < range[0])
      out.push(`${w}: min ${f.min} is below what ${f.length} byte(s) can hold (${range[0]})`);
    if (range && typeof f.max === 'number' && f.max > range[1])
      out.push(`${w}: max ${f.max} is above what ${f.length} byte(s) can hold (${range[1]})`);
    if (typeof f.min === 'number' && typeof f.max === 'number' && f.min > f.max)
      out.push(`${w}: min is greater than max`);
    if (f.default !== undefined) {
      const numeric = f.type === 'uint' || f.type === 'int' || f.type === 'float';
      if (numeric && typeof f.default !== 'number') out.push(`${w}: default must be a number`);
      else if (!numeric && typeof f.default !== 'string') out.push(`${w}: default must be text`);
      else if (typeof f.default === 'number') {
        const lo = f.min ?? range?.[0] ?? -Infinity;
        const hi = f.max ?? range?.[1] ?? Infinity;
        if (f.default < lo || f.default > hi)
          out.push(`${w}: default ${f.default} is outside ${lo}…${hi}`);
      }
    }
    if (f.options) {
      if (f.type !== 'uint' && f.type !== 'int')
        out.push(`${w}: options only apply to uint and int fields`);
      const seen = new Set<number>();
      for (const o of f.options) {
        if (seen.has(o.value)) out.push(`${w}: option value ${o.value} appears twice`);
        seen.add(o.value);
        if (range && (o.value < range[0] || o.value > range[1]))
          out.push(`${w}: option value ${o.value} does not fit in ${f.length} byte(s)`);
      }
    }
  });

  if (out.length === 0 && header && footer) {
    const L = layoutOf(def as CustomProtocolDef)!;
    if (
      def.checksum?.from !== undefined &&
      (!isInt(def.checksum.from) || def.checksum.from < 0 || def.checksum.from > L.payloadLen)
    ) {
      out.push(`checksum.from must be between 0 and ${L.payloadLen}`);
    }
    if (type === 'fixed') {
      const minPayload = Math.max(header.length, ...def.fields.map((f) => f.offset + f.length));
      if (L.payloadLen < minPayload) {
        out.push(
          `framing.length ${def.framing.length} is too short: the header and fields need ${minPayload + L.cksLen + footer.length} bytes with the checksum and footer`,
        );
      }
    }
    if (L.totalLen > MAX_FRAME)
      out.push(`the frame would be ${L.totalLen} bytes (maximum ${MAX_FRAME})`);
    // overlaps: header, then fields by position
    const taken = new Array<string | null>(L.payloadLen).fill(null);
    for (let i = 0; i < header.length && i < taken.length; i++) taken[i] = 'the header';
    for (const f of def.fields) {
      for (let b = f.offset; b < f.offset + f.length && b < taken.length; b++) {
        if (taken[b] !== null) {
          out.push(
            `field "${f.name}" overlaps ${taken[b] === 'the header' ? 'the header' : `field "${taken[b]}"`} at byte ${b}`,
          );
          break;
        }
        taken[b] = f.name;
      }
    }
  }
  return out;
}

// ---- field coding ------------------------------------------------------------------------------

function encodeField(f: CustomFieldDef, v: unknown): Uint8Array {
  const out = new Uint8Array(f.length);
  const little = f.endian === 'little';
  switch (f.type) {
    case 'uint':
    case 'int': {
      if (typeof v !== 'number' || !Number.isInteger(v))
        throw new FieldError(f.name, `${f.label ?? f.name} must be a whole number`);
      const [lo, hi] = fieldRange(f)!;
      const min = Math.max(lo, f.min ?? lo);
      const max = Math.min(hi, f.max ?? hi);
      if (v < min || v > max)
        throw new FieldError(f.name, `${f.label ?? f.name} must be between ${min} and ${max}`);
      let x = v < 0 ? v + 2 ** (8 * f.length) : v;
      for (let i = f.length - 1; i >= 0; i--) {
        out[little ? f.length - 1 - i : i] = x % 256;
        x = Math.floor(x / 256);
      }
      return out;
    }
    case 'float': {
      if (typeof v !== 'number' || !Number.isFinite(v))
        throw new FieldError(f.name, `${f.label ?? f.name} must be a number`);
      if ((f.min !== undefined && v < f.min) || (f.max !== undefined && v > f.max)) {
        throw new FieldError(
          f.name,
          `${f.label ?? f.name} must be between ${f.min ?? '−∞'} and ${f.max ?? '∞'}`,
        );
      }
      const dv = new DataView(out.buffer);
      if (f.length === 4) dv.setFloat32(0, v, little);
      else dv.setFloat64(0, v, little);
      return out;
    }
    case 'ascii': {
      if (typeof v !== 'string') throw new FieldError(f.name, `${f.label ?? f.name} must be text`);
      if (v.length > f.length)
        throw new FieldError(f.name, `${f.label ?? f.name} is at most ${f.length} characters`);
      for (let i = 0; i < v.length; i++) {
        const c = v.charCodeAt(i);
        if (c > 0xff)
          throw new FieldError(
            f.name,
            `${f.label ?? f.name} may only contain characters up to U+00FF`,
          );
        out[i] = c;
      }
      return out;
    }
    default: {
      const r =
        typeof v === 'string'
          ? parseHex(v)
          : { bytes: new Uint8Array(0), error: 'Enter hex bytes' };
      if (r.error) throw new FieldError(f.name, r.error);
      if (r.bytes.length !== f.length)
        throw new FieldError(
          f.name,
          `${f.label ?? f.name} must be exactly ${f.length} byte(s), got ${r.bytes.length}`,
        );
      return r.bytes;
    }
  }
}

function decodeField(f: CustomFieldDef, b: Uint8Array): number | string {
  const little = f.endian === 'little';
  switch (f.type) {
    case 'uint':
    case 'int': {
      let x = 0;
      for (let i = 0; i < f.length; i++) x = x * 256 + b[little ? f.length - 1 - i : i]!;
      if (f.type === 'int' && x >= 2 ** (8 * f.length - 1)) x -= 2 ** (8 * f.length);
      return x;
    }
    case 'float': {
      const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
      return f.length === 4
        ? Number(dv.getFloat32(0, little).toPrecision(8))
        : dv.getFloat64(0, little);
    }
    case 'ascii': {
      let end = b.length;
      while (end > 0 && b[end - 1] === 0) end--;
      return String.fromCharCode(...b.subarray(0, end));
    }
    default:
      return formatHex(b);
  }
}

// ---- compile -----------------------------------------------------------------------------------

function propFor(f: CustomFieldDef): PropSchema {
  const title = f.label ?? f.name;
  if (f.type === 'uint' || f.type === 'int') {
    const [lo, hi] = fieldRange(f)!;
    const minimum = Math.max(lo, f.min ?? lo);
    const maximum = Math.min(hi, f.max ?? hi);
    const def = typeof f.default === 'number' ? f.default : Math.min(Math.max(0, minimum), maximum);
    return {
      type: 'integer',
      title,
      description: f.description,
      minimum,
      maximum,
      default: def,
      ...(f.options ? { 'x-options': f.options } : {}),
    };
  }
  if (f.type === 'float') {
    return {
      type: 'number',
      title,
      description: f.description,
      ...(f.min !== undefined ? { minimum: f.min } : {}),
      ...(f.max !== undefined ? { maximum: f.max } : {}),
      default: typeof f.default === 'number' ? f.default : 0,
    };
  }
  if (f.type === 'ascii') {
    return {
      type: 'string',
      title,
      description: f.description,
      maxLength: f.length,
      default: typeof f.default === 'string' ? f.default : '',
    };
  }
  return {
    type: 'string',
    title,
    description: f.description ?? `${f.length} byte(s), hex`,
    'x-format': 'hex',
    default:
      typeof f.default === 'string'
        ? f.default
        : Array.from({ length: f.length }, () => '00').join(' '),
  };
}

/** The builder form of a definition. */
export function schemaOf(def: CustomProtocolDef): FieldsSchema {
  const properties: Record<string, PropSchema> = {};
  for (const f of [...def.fields].sort((a, b) => a.offset - b.offset))
    properties[f.name] = propFor(f);
  return { type: 'object', properties };
}

const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * Turn a (valid) definition into a protocol plugin: the builder form, frame builder, decoder,
 * integrity check and response-length rule are all generated from it.
 */
export function compileCustomProtocol(def: CustomProtocolDef): ProtocolPlugin {
  const L = layoutOf(def);
  if (!L) throw new Error('Invalid header or footer');
  const sorted = [...def.fields].sort((a, b) => a.offset - b.offset);
  const endian = def.checksum?.endian;

  const build = (fields: Record<string, unknown>): Uint8Array => {
    const payload = new Uint8Array(L.payloadLen);
    payload.set(L.header, 0);
    for (const f of sorted) {
      const v = fields[f.name] ?? f.default;
      if (v === undefined) throw new FieldError(f.name, `${f.label ?? f.name} is required`);
      payload.set(encodeField(f, v), f.offset);
    }
    const cks = computeChecksum(def.checksum?.type, payload.subarray(L.cksFrom), endian);
    return concatBytes(payload, cks, L.footer);
  };

  const parse = (frame: Uint8Array, ctx: ParseContext = {}): ParsedFrame => {
    try {
      const reasons: string[] = [];
      const spans: FieldSpan[] = [];
      const fields: Record<string, unknown> = {};
      const n = frame.length;
      if (n !== L.totalLen) reasons.push(`expected ${L.totalLen} bytes, got ${n}`);
      if (L.header.length && !eq(frame.subarray(0, L.header.length), L.header))
        reasons.push(`header should be ${formatHex(L.header)}`);
      if (
        L.footer.length &&
        n >= L.footer.length &&
        !eq(frame.subarray(n - L.footer.length), L.footer)
      )
        reasons.push(`footer should be ${formatHex(L.footer)}`);

      let cksOk = L.cksLen === 0;
      if (L.header.length && n >= L.header.length)
        spans.push({
          start: 0,
          end: L.header.length,
          name: 'header',
          value: formatHex(frame.subarray(0, L.header.length)),
        });
      const covered = new Array<boolean>(Math.min(n, L.payloadLen)).fill(false);
      for (let i = 0; i < Math.min(L.header.length, covered.length); i++) covered[i] = true;
      for (const f of sorted) {
        if (f.offset + f.length > n) continue;
        const raw = frame.subarray(f.offset, f.offset + f.length);
        const v = decodeField(f, raw);
        fields[f.name] = v;
        const label = f.options?.find((o) => o.value === v)?.label;
        spans.push({
          start: f.offset,
          end: f.offset + f.length,
          name: f.name,
          value: label ? `${v} (${label})` : String(v),
        });
        for (let b = f.offset; b < f.offset + f.length && b < covered.length; b++)
          covered[b] = true;
      }
      for (let b = 0; b < covered.length; b++) {
        if (covered[b]) continue;
        let e = b;
        while (e < covered.length && !covered[e]) e++;
        spans.push({ start: b, end: e, name: 'reserved', value: formatHex(frame.subarray(b, e)) });
        b = e - 1;
      }
      if (L.cksLen && n === L.totalLen) {
        const at = L.payloadLen;
        const want = computeChecksum(def.checksum!.type, frame.subarray(L.cksFrom, at), endian);
        const got = frame.subarray(at, at + L.cksLen);
        cksOk = eq(want, got);
        spans.push({
          start: at,
          end: at + L.cksLen,
          name: 'checksum',
          value: cksOk
            ? `${formatHex(got)} (OK)`
            : `${formatHex(got)} (BAD, expected ${formatHex(want)})`,
        });
        if (!cksOk) reasons.push('checksum mismatch');
      } else if (L.cksLen) cksOk = false;
      if (L.footer.length && n === L.totalLen)
        spans.push({
          start: n - L.footer.length,
          end: n,
          name: 'footer',
          value: formatHex(frame.subarray(n - L.footer.length)),
        });

      const reason = reasons[0];
      const shown = sorted
        .slice(0, 4)
        .filter((f) => f.name in fields)
        .map((f) => `${f.name}=${String(fields[f.name])}`);
      return {
        valid: reasons.length === 0,
        integrityOk: cksOk,
        reason,
        kind: ctx.direction === 'response' ? 'response' : 'request',
        summary: `${def.name}: ${shown.join(', ') || formatHex(frame)}${reason ? ` — ${reason}` : ''}`,
        fields,
        spans: spans.sort((a, b) => a.start - b.start),
      };
    } catch (e) {
      return {
        valid: false,
        integrityOk: false,
        reason: `Parser error: ${e instanceof Error ? e.message : String(e)}`,
        kind: 'unknown',
        summary: `${def.name}: unparsable frame`,
        fields: {},
        spans: [],
      };
    }
  };

  const checkIntegrity = (frame: Uint8Array): boolean => {
    if (frame.length !== L.totalLen) return false;
    if (L.header.length && !eq(frame.subarray(0, L.header.length), L.header)) return false;
    if (L.footer.length && !eq(frame.subarray(frame.length - L.footer.length), L.footer))
      return false;
    if (!L.cksLen) return true;
    return eq(
      computeChecksum(def.checksum!.type, frame.subarray(L.cksFrom, L.payloadLen), endian),
      frame.subarray(L.payloadLen, L.payloadLen + L.cksLen),
    );
  };

  return {
    id: def.id,
    label: def.name,
    framing: def.framing.type,
    fieldsSchema: schemaOf(def),
    build,
    parse,
    checkIntegrity,
    ...(def.response === false ? { expectsResponse: () => false } : {}),
    gapThresholdMs: () => def.framing.gapMs ?? 5,
    expectedResponseLength: (buf) => {
      if (def.framing.type === 'gap') return 'unknown';
      if (def.framing.type === 'delimiter') {
        const f = findDelimitedFrame(buf, {
          start: L.header.length ? L.header : undefined,
          end: L.footer,
        });
        return f ? f.offset + f.length : null;
      }
      return L.totalLen;
    },
  };
}

/** A starting point for the editor: a small fixed-length device protocol with a CRC. */
export function customTemplate(): CustomProtocolDef {
  return {
    id: 'my-device',
    name: 'My device',
    description: 'Header AA 55, one address byte, a command, a float32 value, CRC-16/Modbus.',
    framing: { type: 'fixed', length: 10 },
    header: 'AA 55',
    fields: [
      { name: 'address', offset: 2, length: 1, type: 'uint', default: 1, min: 1, max: 247 },
      {
        name: 'command',
        offset: 3,
        length: 1,
        type: 'uint',
        default: 1,
        options: [
          { value: 1, label: 'Read' },
          { value: 2, label: 'Write' },
        ],
      },
      { name: 'value', offset: 4, length: 4, type: 'float', endian: 'little', default: 0 },
    ],
    checksum: { type: 'crc16-modbus', endian: 'little' },
  };
}
