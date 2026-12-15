import { crc16ModbusBytes, hasValidCrc16Modbus } from '../crc/crc16modbus';
import type { RegisterTableName } from '../decode/registerMap';
import { bytesToRegisters } from '../decode/dataTypes';
import { charTimeMs, type BusSettings } from '../transport/types';
import { concatBytes, formatHex, parseHex } from '../util/hex';
import { parseBitList, parseU16List } from './schemaForm';
import {
  FieldError,
  type FieldSpan,
  type FieldsSchema,
  type ParseContext,
  type ParsedFrame,
  type ProtocolPlugin,
} from './types';

export const MODBUS_RTU_ID = 'modbus-rtu';

export const FUNCTION_NAMES: Record<number, string> = {
  0x01: 'Read Coils',
  0x02: 'Read Discrete Inputs',
  0x03: 'Read Holding Registers',
  0x04: 'Read Input Registers',
  0x05: 'Write Single Coil',
  0x06: 'Write Single Register',
  0x0f: 'Write Multiple Coils',
  0x10: 'Write Multiple Registers',
  0x17: 'Read/Write Multiple Registers',
};

export const EXCEPTION_NAMES: Record<number, string> = {
  0x01: 'Illegal Function',
  0x02: 'Illegal Data Address',
  0x03: 'Illegal Data Value',
  0x04: 'Server Device Failure',
  0x05: 'Acknowledge',
  0x06: 'Server Device Busy',
  0x07: 'Negative Acknowledge',
  0x08: 'Memory Parity Error',
  0x0a: 'Gateway Path Unavailable',
  0x0b: 'Gateway Target Device Failed to Respond',
};

const hex2 = (n: number) => n.toString(16).toUpperCase().padStart(2, '0');

export function exceptionName(code: number): string {
  if (EXCEPTION_NAMES[code]) return EXCEPTION_NAMES[code];
  return code === 0x09 ? 'Reserved (not defined by the spec)' : `Unknown exception 0x${hex2(code)}`;
}

/** Name for a function code; the exception bit (0x80) is ignored. */
export function functionName(fc: number): string {
  return FUNCTION_NAMES[fc & 0x7f] ?? `Function 0x${hex2(fc & 0x7f)}`;
}

const KNOWN_FCS = [1, 2, 3, 4, 5, 6, 15, 16, 23];

export const fieldsSchema: FieldsSchema = {
  type: 'object',
  properties: {
    slave: {
      type: 'integer',
      title: 'Slave address',
      minimum: 0,
      maximum: 255,
      default: 1,
      description: '1–247. 0 is broadcast (no response).',
    },
    fc: {
      type: 'integer',
      title: 'Function',
      minimum: 1,
      maximum: 255,
      default: 3,
      'x-options': [
        { value: 1, label: '01 Read Coils' },
        { value: 2, label: '02 Read Discrete Inputs' },
        { value: 3, label: '03 Read Holding Registers' },
        { value: 4, label: '04 Read Input Registers' },
        { value: 5, label: '05 Write Single Coil' },
        { value: 6, label: '06 Write Single Register' },
        { value: 15, label: '0F Write Multiple Coils' },
        { value: 16, label: '10 Write Multiple Registers' },
        { value: 23, label: '17 Read/Write Multiple Registers' },
      ],
    },
    start: {
      type: 'integer',
      title: 'Start address',
      minimum: 0,
      maximum: 65535,
      default: 0,
      description: 'Zero-based protocol address (register 40001 is address 0).',
      'x-showWhen': { fc: [1, 2, 3, 4, 5, 6, 15, 16] },
    },
    count: {
      type: 'integer',
      title: 'Quantity',
      minimum: 0,
      maximum: 65535,
      default: 10,
      description: 'Max 2000 coils or 125 registers.',
      'x-showWhen': { fc: [1, 2, 3, 4] },
    },
    coil: {
      type: 'boolean',
      title: 'Coil ON',
      default: true,
      'x-showWhen': { fc: [5] },
    },
    value: {
      type: 'integer',
      title: 'Register value',
      minimum: 0,
      maximum: 65535,
      default: 0,
      'x-showWhen': { fc: [6] },
    },
    coils: {
      type: 'string',
      title: 'Coil values',
      default: '1 0 1 1',
      description: 'Bits, first coil first: 1 0 1 1 or 1011.',
      'x-format': 'bitlist',
      'x-showWhen': { fc: [15] },
    },
    readStart: {
      type: 'integer',
      title: 'Read start address',
      minimum: 0,
      maximum: 65535,
      default: 0,
      'x-showWhen': { fc: [23] },
    },
    readCount: {
      type: 'integer',
      title: 'Read quantity',
      minimum: 0,
      maximum: 65535,
      default: 2,
      description: 'Max 125 registers.',
      'x-showWhen': { fc: [23] },
    },
    writeStart: {
      type: 'integer',
      title: 'Write start address',
      minimum: 0,
      maximum: 65535,
      default: 0,
      'x-showWhen': { fc: [23] },
    },
    values: {
      type: 'string',
      title: 'Register values to write',
      default: '1, 2',
      description:
        'Decimal or 0x hex, separated by commas or spaces. Count is taken from the list.',
      'x-format': 'u16list',
      'x-showWhen': { fc: [16, 23] },
    },
    data: {
      type: 'string',
      title: 'Data bytes (hex)',
      default: '',
      description: 'Everything between the function code and the CRC. May be empty.',
      'x-format': 'hex',
      'x-showWhen': { fc: { not: KNOWN_FCS } },
    },
    allowOutOfSpec: {
      type: 'boolean',
      title: 'Allow out-of-spec values',
      default: false,
      description: 'Skip the Modbus limits (e.g. 200 registers) to test how a device reacts.',
    },
  },
};

// ---------------------------------------------------------------------------------------------
// build
// ---------------------------------------------------------------------------------------------

type Fields = Record<string, unknown>;

function int(f: Fields, key: string, min: number, max: number, label = key): number {
  const v = f[key];
  if (typeof v !== 'number' || !Number.isInteger(v))
    throw new FieldError(key, `${label} is required`);
  if (v < min || v > max) throw new FieldError(key, `${label} must be between ${min} and ${max}`);
  return v;
}

function u16List(f: Fields, key: string): number[] {
  const v = f[key];
  let list: number[];
  if (typeof v === 'string') {
    const r = parseU16List(v);
    if (r.error) throw new FieldError(key, r.error);
    list = r.values;
  } else if (Array.isArray(v) && v.every((n) => typeof n === 'number' && Number.isInteger(n))) {
    list = v as number[];
  } else throw new FieldError(key, 'Enter a list of numbers');
  for (const n of list)
    if (n < -32768 || n > 65535) throw new FieldError(key, `${n} does not fit in 16 bits`);
  return list;
}

function bitList(f: Fields, key: string): boolean[] {
  const v = f[key];
  if (typeof v === 'string') {
    const r = parseBitList(v);
    if (r.error) throw new FieldError(key, r.error);
    return r.values;
  }
  if (Array.isArray(v)) return v.map((b) => b === true || b === 1);
  throw new FieldError(key, 'Enter a list of bits');
}

function pushU16(out: number[], v: number): void {
  out.push((v >> 8) & 0xff, v & 0xff);
}

function listLength(
  key: string,
  len: number,
  min: number,
  max: number,
  strictMax: number,
  lenient: boolean,
) {
  const hi = lenient ? max : strictMax;
  if (len < min || len > hi) throw new FieldError(key, `Need ${min}–${hi} entries, got ${len}`);
}

/** Build a complete Modbus RTU frame (slave, PDU, CRC). Throws FieldError for bad input. */
export function build(fields: Fields): Uint8Array {
  const lenient = fields.allowOutOfSpec === true;
  const slave = int(fields, 'slave', 0, lenient ? 255 : 247, 'Slave address');
  const fc = int(fields, 'fc', 1, lenient ? 255 : 127, 'Function code');
  const body: number[] = [slave, fc];

  const readQty = (key: string, strictMax: number) =>
    lenient ? int(fields, key, 0, 65535, 'Quantity') : int(fields, key, 1, strictMax, 'Quantity');
  const checkSpan = (startKey: string, start: number, qty: number, qtyKey: string) => {
    if (!lenient && start + qty > 65536) {
      throw new FieldError(qtyKey, `${startKey} + quantity runs past address 65535`);
    }
  };

  switch (fc) {
    case 1:
    case 2:
    case 3:
    case 4: {
      const start = int(fields, 'start', 0, 65535, 'Start address');
      const qty = readQty('count', fc <= 2 ? 2000 : 125);
      checkSpan('Start address', start, qty, 'count');
      pushU16(body, start);
      pushU16(body, qty);
      break;
    }
    case 5: {
      if (typeof fields.coil !== 'boolean') throw new FieldError('coil', 'Coil state is required');
      pushU16(body, int(fields, 'start', 0, 65535, 'Coil address'));
      pushU16(body, fields.coil ? 0xff00 : 0x0000);
      break;
    }
    case 6: {
      pushU16(body, int(fields, 'start', 0, 65535, 'Register address'));
      pushU16(body, int(fields, 'value', 0, 65535, 'Value'));
      break;
    }
    case 15: {
      const start = int(fields, 'start', 0, 65535, 'Start address');
      const bits = bitList(fields, 'coils');
      listLength('coils', bits.length, 1, 2040, 1968, lenient);
      checkSpan('Start address', start, bits.length, 'coils');
      const bytes = new Array<number>(Math.ceil(bits.length / 8)).fill(0);
      bits.forEach((b, i) => {
        if (b) bytes[i >> 3]! |= 1 << (i & 7);
      });
      pushU16(body, start);
      pushU16(body, bits.length);
      body.push(bytes.length, ...bytes);
      break;
    }
    case 16: {
      const start = int(fields, 'start', 0, 65535, 'Start address');
      const vals = u16List(fields, 'values');
      listLength('values', vals.length, 1, 127, 123, lenient);
      checkSpan('Start address', start, vals.length, 'values');
      pushU16(body, start);
      pushU16(body, vals.length);
      body.push(vals.length * 2);
      for (const v of vals) pushU16(body, v & 0xffff);
      break;
    }
    case 23: {
      const rStart = int(fields, 'readStart', 0, 65535, 'Read start address');
      const rQty = readQty('readCount', 125);
      const wStart = int(fields, 'writeStart', 0, 65535, 'Write start address');
      const vals = u16List(fields, 'values');
      listLength('values', vals.length, 1, 127, 121, lenient);
      checkSpan('Read start address', rStart, rQty, 'readCount');
      checkSpan('Write start address', wStart, vals.length, 'values');
      pushU16(body, rStart);
      pushU16(body, rQty);
      pushU16(body, wStart);
      pushU16(body, vals.length);
      body.push(vals.length * 2);
      for (const v of vals) pushU16(body, v & 0xffff);
      break;
    }
    default: {
      const d = fields.data;
      let data: Uint8Array;
      if (d === undefined || d === '') data = new Uint8Array(0);
      else if (typeof d === 'string') {
        const r = parseHex(d);
        if (r.error) throw new FieldError('data', r.error);
        data = r.bytes;
      } else if (d instanceof Uint8Array) data = d;
      else if (Array.isArray(d) && d.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
        data = Uint8Array.from(d as number[]);
      } else throw new FieldError('data', 'Data must be hex bytes');
      body.push(...data);
    }
  }
  const frame = Uint8Array.from(body);
  return concatBytes(frame, crc16ModbusBytes(frame));
}

// ---------------------------------------------------------------------------------------------
// parse
// ---------------------------------------------------------------------------------------------

const u16 = (f: Uint8Array, o: number) => (f[o]! << 8) | f[o + 1]!;

const TABLE_FOR_FC: Record<number, RegisterTableName> = {
  1: 'coils',
  2: 'discrete',
  3: 'holding',
  4: 'input',
  23: 'holding',
};

function unpackBits(data: Uint8Array, count: number): boolean[] {
  const bits: boolean[] = [];
  for (let i = 0; i < count && i >> 3 < data.length; i++)
    bits.push(((data[i >> 3]! >> (i & 7)) & 1) === 1);
  return bits;
}

class Builder {
  spans: FieldSpan[] = [];
  fields: Record<string, unknown> = {};
  reason: string | undefined;
  constructor(readonly frame: Uint8Array) {}

  span(start: number, end: number, name: string, value: string): void {
    if (start < end && end <= this.frame.length) this.spans.push({ start, end, name, value });
  }
  fail(reason: string): void {
    this.reason ??= reason;
  }
}

function finish(
  b: Builder,
  kind: ParsedFrame['kind'],
  summary: string,
  crcOk: boolean,
): ParsedFrame {
  const n = b.frame.length;
  if (n >= 4) {
    const expected = crc16ModbusBytes(b.frame.subarray(0, n - 2));
    b.span(
      n - 2,
      n,
      'crc',
      crcOk
        ? `${formatHex(b.frame.subarray(n - 2))} (OK)`
        : `${formatHex(b.frame.subarray(n - 2))} (BAD, expected ${formatHex(expected)})`,
    );
  }
  if (!crcOk && !b.reason) b.fail('CRC mismatch');
  return {
    valid: crcOk && !b.reason,
    integrityOk: crcOk,
    reason: b.reason,
    kind,
    summary: b.reason && kind !== 'unknown' ? `${summary} — ${b.reason}` : summary,
    fields: b.fields,
    spans: b.spans.sort((x, y) => x.start - y.start),
  };
}

function tooShort(frame: Uint8Array): ParsedFrame {
  return {
    valid: false,
    integrityOk: false,
    reason: `Frame too short (${frame.length} bytes, need at least 4)`,
    kind: 'unknown',
    summary: `Short frame: ${formatHex(frame)}`,
    fields: {},
    spans: [],
  };
}

function parseRequest(frame: Uint8Array): ParsedFrame {
  if (frame.length < 4) return tooShort(frame);
  const b = new Builder(frame);
  const end = frame.length - 2; // end of slave+PDU
  const slave = frame[0]!;
  const fc = frame[1]!;
  b.fields.slave = slave;
  b.fields.fc = fc;
  b.span(0, 1, 'slave', slave === 0 ? '0 (broadcast)' : String(slave));
  b.span(1, 2, 'function', `${fc} (${functionName(fc)})`);
  const expectLen = (n: number) => {
    if (end !== n)
      b.fail(`${functionName(fc)} request must be ${n + 2} bytes, got ${frame.length}`);
    return end === n;
  };
  let summary = `${functionName(fc)}`;

  switch (fc) {
    case 1:
    case 2:
    case 3:
    case 4: {
      if (expectLen(6)) {
        const start = u16(frame, 2);
        const count = u16(frame, 4);
        b.fields.start = start;
        b.fields.count = count;
        b.span(2, 4, 'start', String(start));
        b.span(4, 6, 'count', String(count));
        summary += `: start ${start}, count ${count}`;
      }
      break;
    }
    case 5:
    case 6: {
      if (expectLen(6)) {
        const addr = u16(frame, 2);
        const val = u16(frame, 4);
        b.fields.start = addr;
        b.span(2, 4, 'address', String(addr));
        if (fc === 5) {
          b.fields.coil = val === 0xff00;
          b.fields.value = val;
          const label = val === 0xff00 ? 'ON' : val === 0 ? 'OFF' : 'invalid';
          b.span(4, 6, 'value', `0x${val.toString(16).toUpperCase().padStart(4, '0')} (${label})`);
          if (label === 'invalid') b.fail('Coil value must be FF00 (ON) or 0000 (OFF)');
          summary += `: coil ${addr} ${label}`;
        } else {
          b.fields.value = val;
          b.span(4, 6, 'value', String(val));
          summary += `: register ${addr} = ${val}`;
        }
      }
      break;
    }
    case 15:
    case 16: {
      if (end < 7) {
        b.fail(`${functionName(fc)} request too short`);
        break;
      }
      const start = u16(frame, 2);
      const count = u16(frame, 4);
      const bc = frame[6]!;
      b.fields.start = start;
      b.fields.count = count;
      b.span(2, 4, 'start', String(start));
      b.span(4, 6, 'count', String(count));
      b.span(6, 7, 'byteCount', String(bc));
      const data = frame.subarray(7, Math.min(end, 7 + bc));
      b.span(7, Math.min(end, 7 + bc), 'data', formatHex(data));
      if (fc === 15) {
        b.fields.coils = unpackBits(data, count);
        if (bc !== Math.ceil(count / 8)) b.fail(`Byte count ${bc} does not match ${count} coils`);
      } else {
        b.fields.values = bytesToRegisters(data);
        if (bc !== count * 2) b.fail(`Byte count ${bc} does not match ${count} registers`);
      }
      if (end !== 7 + bc) b.fail(`Length does not match byte count ${bc}`);
      summary += `: start ${start}, count ${count}`;
      break;
    }
    case 23: {
      if (end < 11) {
        b.fail('Read/Write request too short');
        break;
      }
      const rStart = u16(frame, 2);
      const rCount = u16(frame, 4);
      const wStart = u16(frame, 6);
      const wCount = u16(frame, 8);
      const bc = frame[10]!;
      Object.assign(b.fields, {
        readStart: rStart,
        readCount: rCount,
        writeStart: wStart,
        writeCount: wCount,
      });
      b.span(2, 4, 'readStart', String(rStart));
      b.span(4, 6, 'readCount', String(rCount));
      b.span(6, 8, 'writeStart', String(wStart));
      b.span(8, 10, 'writeCount', String(wCount));
      b.span(10, 11, 'byteCount', String(bc));
      const data = frame.subarray(11, Math.min(end, 11 + bc));
      b.span(11, Math.min(end, 11 + bc), 'data', formatHex(data));
      b.fields.values = bytesToRegisters(data);
      if (bc !== wCount * 2) b.fail(`Byte count ${bc} does not match ${wCount} registers`);
      if (end !== 11 + bc) b.fail(`Length does not match byte count ${bc}`);
      summary += `: read ${rCount}@${rStart}, write ${wCount}@${wStart}`;
      break;
    }
    default: {
      const data = frame.subarray(2, end);
      b.fields.data = formatHex(data);
      b.span(2, end, 'data', formatHex(data));
      summary += `: ${data.length} data byte${data.length === 1 ? '' : 's'}`;
    }
  }
  return finish(b, 'request', summary, hasValidCrc16Modbus(frame));
}

function parseResponse(frame: Uint8Array, req: ParsedFrame | null | undefined): ParsedFrame {
  if (frame.length < 4) return tooShort(frame);
  const b = new Builder(frame);
  const end = frame.length - 2;
  const slave = frame[0]!;
  const fc = frame[1]!;
  const base = fc & 0x7f;
  b.fields.slave = slave;
  b.fields.fc = fc;
  b.span(0, 1, 'slave', String(slave));
  b.span(1, 2, 'function', `${fc} (${functionName(fc)}${fc & 0x80 ? ' exception' : ''})`);

  if (fc & 0x80) {
    if (end !== 3) b.fail(`Exception response must be 5 bytes, got ${frame.length}`);
    const code = frame[2] ?? 0;
    const name = exceptionName(code);
    b.fields.exceptionCode = code;
    b.fields.exceptionName = name;
    b.span(2, 3, 'exception', `${code} (${name})`);
    return finish(
      b,
      'exception',
      `Exception ${hex2(code)}: ${name} (${functionName(fc)})`,
      hasValidCrc16Modbus(frame),
    );
  }

  // inherit the request's address so values become addressable
  const reqFields = req?.fields ?? {};
  const table = TABLE_FOR_FC[base];
  if (table && req && req.kind === 'request') {
    const start = base === 23 ? reqFields.readStart : reqFields.start;
    if (typeof start === 'number') {
      b.fields.startAddress = start;
      b.fields.table = table;
    }
  }
  let summary = functionName(fc);

  switch (base) {
    case 1:
    case 2: {
      if (end < 3) {
        b.fail('Response too short');
        break;
      }
      const bc = frame[2]!;
      b.fields.byteCount = bc;
      b.span(2, 3, 'byteCount', String(bc));
      b.span(3, Math.min(end, 3 + bc), 'data', formatHex(frame.subarray(3, Math.min(end, 3 + bc))));
      if (end !== 3 + bc) b.fail(`Length does not match byte count ${bc}`);
      const requested = typeof reqFields.count === 'number' ? reqFields.count : undefined;
      const bits = unpackBits(frame.subarray(3, Math.min(end, 3 + bc)), requested ?? bc * 8);
      b.fields.bits = bits;
      summary += `: ${bits.length} bit${bits.length === 1 ? '' : 's'}`;
      break;
    }
    case 3:
    case 4:
    case 23: {
      if (end < 3) {
        b.fail('Response too short');
        break;
      }
      const bc = frame[2]!;
      b.fields.byteCount = bc;
      b.span(2, 3, 'byteCount', String(bc));
      const data = frame.subarray(3, Math.min(end, 3 + bc));
      b.span(3, 3 + data.length, 'data', formatHex(data));
      if (end !== 3 + bc) b.fail(`Length does not match byte count ${bc}`);
      else if (bc % 2) b.fail(`Odd byte count ${bc}`);
      b.fields.registers = bytesToRegisters(data);
      summary += `: ${bc >> 1} register${bc >> 1 === 1 ? '' : 's'}`;
      break;
    }
    case 5:
    case 6: {
      if (end !== 6) {
        b.fail(`${functionName(fc)} response must be 8 bytes, got ${frame.length}`);
        break;
      }
      const addr = u16(frame, 2);
      const val = u16(frame, 4);
      b.fields.start = addr;
      b.fields.value = val;
      b.span(2, 4, 'address', String(addr));
      b.span(4, 6, 'value', `0x${val.toString(16).toUpperCase().padStart(4, '0')}`);
      summary += `: echo address ${addr}`;
      break;
    }
    case 15:
    case 16: {
      if (end !== 6) {
        b.fail(`${functionName(fc)} response must be 8 bytes, got ${frame.length}`);
        break;
      }
      const start = u16(frame, 2);
      const count = u16(frame, 4);
      b.fields.start = start;
      b.fields.count = count;
      b.span(2, 4, 'start', String(start));
      b.span(4, 6, 'count', String(count));
      summary += `: wrote ${count} at ${start}`;
      break;
    }
    default: {
      const data = frame.subarray(2, end);
      b.fields.data = formatHex(data);
      b.span(2, end, 'data', formatHex(data));
      summary += `: ${data.length} data byte${data.length === 1 ? '' : 's'}`;
    }
  }
  return finish(b, 'response', summary, hasValidCrc16Modbus(frame));
}

/** Guess request vs response when the caller does not know (sniffed traffic). */
function looksLikeRequest(frame: Uint8Array): boolean {
  if (frame.length < 4) return true;
  const fc = frame[1]!;
  if (fc & 0x80) return false;
  const n = frame.length;
  switch (fc) {
    case 1:
    case 2:
    case 3:
    case 4:
      return n === 8;
    case 5:
    case 6:
      return true; // request and response are identical; callers with context should say so
    case 15:
    case 16:
      return n !== 8;
    case 23:
      return n >= 13 && n === 13 + frame[10]!;
    default:
      return true;
  }
}

export function parse(frame: Uint8Array, ctx: ParseContext = {}): ParsedFrame {
  try {
    const dir = ctx.direction ?? 'request';
    const asRequest = dir === 'request' || (dir === 'unknown' && looksLikeRequest(frame));
    return asRequest ? parseRequest(frame) : parseResponse(frame, ctx.request);
  } catch (e) {
    return {
      valid: false,
      integrityOk: false,
      reason: `Parser error: ${e instanceof Error ? e.message : String(e)}`,
      kind: 'unknown',
      summary: 'Unparsable frame',
      fields: {},
      spans: [],
    };
  }
}

export function checkIntegrity(frame: Uint8Array): boolean {
  return frame.length >= 4 && hasValidCrc16Modbus(frame);
}

export function pair(req: ParsedFrame, res: ParsedFrame): boolean {
  const rs = req.fields.slave;
  const rf = req.fields.fc;
  const ps = res.fields.slave;
  const pf = res.fields.fc;
  if (typeof rs !== 'number' || typeof rf !== 'number') return false;
  if (typeof ps !== 'number' || typeof pf !== 'number') return false;
  return rs === ps && (pf & 0x7f) === rf;
}

/** Modbus RTU frame gap: 3.5 characters, fixed at 1.75 ms above 19200 baud. */
export function gapThresholdMs(bus: BusSettings): number {
  if (bus.interFrameMs !== null) return bus.interFrameMs;
  return bus.baudRate > 19200 ? 1.75 : 3.5 * charTimeMs(bus);
}

export function expectedResponseLength(buf: Uint8Array): number | null | 'unknown' {
  if (buf.length < 2) return null;
  const fc = buf[1]!;
  if (fc & 0x80) return 5;
  switch (fc) {
    case 1:
    case 2:
    case 3:
    case 4:
    case 23:
      return buf.length < 3 ? null : 5 + buf[2]!;
    case 5:
    case 6:
    case 15:
    case 16:
      return 8;
    default:
      return 'unknown';
  }
}

export const modbusRtu: ProtocolPlugin = {
  id: MODBUS_RTU_ID,
  label: 'Modbus RTU',
  framing: 'gap',
  fieldsSchema,
  build,
  parse,
  checkIntegrity,
  pair,
  expectsResponse: (req) => req.fields.slave !== 0, // a broadcast is not answered
  gapThresholdMs,
  expectedResponseLength,
};
