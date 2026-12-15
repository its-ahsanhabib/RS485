import { appendChecksum } from '../crc';
import { lrc } from '../crc/lrc';
import { findDelimitedFrame } from '../framing/delimiterFramer';
import type { BusSettings } from '../transport/types';
import { formatHex } from '../util/hex';
import { modbusRtu } from './modbusRtu';
import type { FieldSpan, ParseContext, ParsedFrame, ProtocolPlugin } from './types';

export const MODBUS_ASCII_ID = 'modbus-ascii';

const COLON = 0x3a;
const CR = 0x0d;
const LF = 0x0a;
export const ASCII_DELIMITERS = {
  start: Uint8Array.of(COLON),
  end: Uint8Array.of(CR, LF),
} as const;

const HEX = '0123456789ABCDEF';

/** `slave + PDU` bytes → `:` hex digits, LRC, CR LF. */
export function aduToAscii(adu: Uint8Array): Uint8Array {
  const body = Uint8Array.from([...adu, lrc(adu)]);
  const out = new Uint8Array(1 + body.length * 2 + 2);
  out[0] = COLON;
  body.forEach((b, i) => {
    out[1 + i * 2] = HEX.charCodeAt(b >> 4);
    out[2 + i * 2] = HEX.charCodeAt(b & 15);
  });
  out[out.length - 2] = CR;
  out[out.length - 1] = LF;
  return out;
}

const nibble = (c: number): number =>
  c >= 0x30 && c <= 0x39
    ? c - 0x30
    : c >= 0x41 && c <= 0x46
      ? c - 0x41 + 10
      : c >= 0x61 && c <= 0x66
        ? c - 0x61 + 10
        : -1;

export type AsciiDecode =
  { ok: true; adu: Uint8Array; lrc: number } | { ok: false; reason: string };

/** Take a frame apart. Does not check the LRC. Never throws. */
export function decodeAscii(frame: Uint8Array): AsciiDecode {
  const n = frame.length;
  if (n < 9) return { ok: false, reason: `Too short for a Modbus ASCII frame (${n} bytes)` };
  if (frame[0] !== COLON) return { ok: false, reason: 'Does not start with ":"' };
  if (frame[n - 2] !== CR || frame[n - 1] !== LF)
    return { ok: false, reason: 'Does not end with CR LF' };
  const digits = n - 3;
  if (digits % 2) return { ok: false, reason: 'Odd number of hex digits' };
  const bytes = new Uint8Array(digits / 2);
  for (let i = 0; i < bytes.length; i++) {
    const hi = nibble(frame[1 + i * 2]!);
    const lo = nibble(frame[2 + i * 2]!);
    if (hi < 0 || lo < 0) {
      return { ok: false, reason: `Invalid hex digit at position ${1 + i * 2 + (hi < 0 ? 0 : 1)}` };
    }
    bytes[i] = (hi << 4) | lo;
  }
  return { ok: true, adu: bytes.slice(0, -1), lrc: bytes[bytes.length - 1]! };
}

/** ASCII frame → the equivalent RTU frame (with a freshly computed CRC), or null if undecodable. */
export function asciiToRtu(frame: Uint8Array): Uint8Array | null {
  const d = decodeAscii(frame);
  return d.ok ? appendChecksum(d.adu, 'crc16-modbus') : null;
}

/** RTU frame → ASCII frame (drops the CRC, adds the LRC and the markers). */
export function rtuToAscii(rtu: Uint8Array): Uint8Array {
  return aduToAscii(rtu.slice(0, -2));
}

export const fieldsSchema = modbusRtu.fieldsSchema;

export function build(fields: Record<string, unknown>): Uint8Array {
  return rtuToAscii(modbusRtu.build(fields)); // same ADU, different line coding
}

const invalid = (frame: Uint8Array, reason: string): ParsedFrame => ({
  valid: false,
  integrityOk: false,
  reason,
  kind: 'unknown',
  summary: `Not a Modbus ASCII frame: ${reason}`,
  fields: {},
  spans: frame.length
    ? [{ start: 0, end: Math.min(1, frame.length), name: 'start', value: ':' }].filter(
        () => frame[0] === COLON,
      )
    : [],
});

/**
 * Parse by decoding the ASCII into the equivalent RTU frame and reusing the RTU parser, so the
 * decoded fields are identical (slave, fc, start, count, registers, bits, startAddress, table…).
 * Byte spans are mapped back onto the ASCII text: each binary byte is two characters.
 */
export function parse(frame: Uint8Array, ctx: ParseContext = {}): ParsedFrame {
  try {
    const d = decodeAscii(frame);
    if (!d.ok) return invalid(frame, d.reason);
    const lrcOk = lrc(d.adu) === d.lrc;
    const rtu = appendChecksum(d.adu, 'crc16-modbus');
    const p = modbusRtu.parse(rtu, ctx);
    const n = frame.length;
    const spans: FieldSpan[] = [{ start: 0, end: 1, name: 'start', value: ':' }];
    for (const s of p.spans) {
      if (s.name === 'crc') continue;
      spans.push({ ...s, start: 1 + s.start * 2, end: 1 + s.end * 2 });
    }
    const want = lrc(d.adu).toString(16).toUpperCase().padStart(2, '0');
    const got = d.lrc.toString(16).toUpperCase().padStart(2, '0');
    spans.push({
      start: n - 4,
      end: n - 2,
      name: 'lrc',
      value: lrcOk ? `${got} (OK)` : `${got} (BAD, expected ${want})`,
    });
    spans.push({ start: n - 2, end: n, name: 'end', value: 'CR LF' });
    const reason =
      p.reason && p.reason !== 'CRC mismatch' ? p.reason : lrcOk ? undefined : 'LRC mismatch';
    return {
      valid: lrcOk && !reason,
      integrityOk: lrcOk,
      reason,
      kind: p.kind,
      summary:
        reason && p.kind !== 'unknown' ? `${p.summary.split(' — ')[0]} — ${reason}` : p.summary,
      fields: p.fields,
      spans: spans.sort((a, b) => a.start - b.start),
    };
  } catch (e) {
    return invalid(frame, `Parser error: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export function checkIntegrity(frame: Uint8Array): boolean {
  const d = decodeAscii(frame);
  return d.ok && lrc(d.adu) === d.lrc;
}

/** The line is complete at CR LF; leading noise before ":" is counted so the slice includes it. */
export function expectedResponseLength(buf: Uint8Array): number | null | 'unknown' {
  if (buf.length === 0) return null;
  const f = findDelimitedFrame(buf, ASCII_DELIMITERS);
  return f ? f.offset + f.length : null;
}

export function gapThresholdMs(bus: BusSettings): number {
  return bus.interFrameMs ?? 10; // ASCII frames end at LF; this is only the quiet time before sending
}

export const modbusAscii: ProtocolPlugin = {
  id: MODBUS_ASCII_ID,
  label: 'Modbus ASCII',
  framing: 'delimiter',
  fieldsSchema,
  build,
  parse,
  checkIntegrity,
  pair: modbusRtu.pair,
  expectsResponse: modbusRtu.expectsResponse,
  gapThresholdMs,
  expectedResponseLength,
};

/** For display in tests and docs: `:01 03 …` as text. */
export const asText = (frame: Uint8Array): string =>
  String.fromCharCode(...frame)
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n') || formatHex(frame);
