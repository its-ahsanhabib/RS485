import {
  bacnetDataCrcBytes,
  bacnetHeaderCrc,
  hasValidBacnetDataCrc,
  hasValidBacnetHeaderCrc,
} from '../../crc';

/** BACnet MS/TP frame layer (ASHRAE 135 clause 9): `55 FF type dest src len(2) hdrCRC [data dataCRC(2)]`. */

export const PREAMBLE = [0x55, 0xff] as const;
export const HEADER_LEN = 8;
export const MAX_DATA = 501;
export const BROADCAST_MAC = 255;

export const FRAME_TYPES: Record<number, string> = {
  0: 'Token',
  1: 'Poll For Master',
  2: 'Reply To Poll For Master',
  3: 'Test Request',
  4: 'Test Response',
  5: 'Data Expecting Reply',
  6: 'Data Not Expecting Reply',
  7: 'Reply Postponed',
};
export const frameTypeName = (t: number): string =>
  FRAME_TYPES[t] ?? (t >= 32 ? `Proprietary type ${t}` : `Reserved type ${t}`);

export interface MstpInput {
  type: number;
  dest: number;
  src: number;
  data?: Uint8Array;
}

export function buildMstpFrame(f: MstpInput): Uint8Array {
  const data = f.data ?? new Uint8Array(0);
  if (data.length > MAX_DATA) throw new RangeError('MS/TP data is at most 501 bytes');
  const head = Uint8Array.of(f.type, f.dest, f.src, data.length >> 8, data.length & 0xff);
  const out = [...PREAMBLE, ...head, bacnetHeaderCrc(head)];
  if (data.length) out.push(...data, ...bacnetDataCrcBytes(data));
  return Uint8Array.from(out);
}

export interface MstpParse {
  /** Preamble, length and header CRC are good and the whole frame is present. */
  ok: boolean;
  reason?: string;
  headerCrcOk: boolean;
  dataCrcOk: boolean;
  type: number;
  dest: number;
  src: number;
  data: Uint8Array;
  /** Bytes the frame occupies. */
  length: number;
}

const BAD: MstpParse = {
  ok: false,
  headerCrcOk: false,
  dataCrcOk: false,
  type: 0,
  dest: 0,
  src: 0,
  data: new Uint8Array(0),
  length: 0,
};

/** Never throws. Bytes after the frame (e.g. the optional 0xFF pad) are ignored. */
export function parseMstpFrame(b: Uint8Array): MstpParse {
  if (b.length < HEADER_LEN) return { ...BAD, reason: 'Shorter than an MS/TP header (8 bytes)' };
  if (b[0] !== 0x55 || b[1] !== 0xff) return { ...BAD, reason: 'Does not start with 55 FF' };
  const len = (b[5]! << 8) | b[6]!;
  const headerCrcOk = hasValidBacnetHeaderCrc(b.subarray(2, 8));
  const base = { ...BAD, headerCrcOk, type: b[2]!, dest: b[3]!, src: b[4]! };
  if (!headerCrcOk) return { ...base, reason: 'Header CRC mismatch' };
  if (len > MAX_DATA) return { ...base, reason: `Data length ${len} is above 501` };
  const total = HEADER_LEN + (len ? len + 2 : 0);
  if (b.length < total)
    return { ...base, length: total, reason: `Incomplete: ${b.length} of ${total} bytes` };
  const data = b.slice(HEADER_LEN, HEADER_LEN + len);
  const dataCrcOk = len === 0 || hasValidBacnetDataCrc(b.subarray(HEADER_LEN, total));
  return {
    ...base,
    ok: true,
    dataCrcOk,
    reason: dataCrcOk ? undefined : 'Data CRC mismatch',
    data,
    length: total,
  };
}

export const hasValidMstpCrcs = (b: Uint8Array): boolean => {
  const p = parseMstpFrame(b);
  return p.ok && p.dataCrcOk;
};

export type MstpProbe =
  { kind: 'need-more' } | { kind: 'garbage' } | { kind: 'frame'; length: number; crcOk: boolean };

export function probeMstpFrame(buf: Uint8Array): MstpProbe {
  if (buf.length >= 1 && buf[0] !== 0x55) return { kind: 'garbage' };
  if (buf.length >= 2 && buf[1] !== 0xff) return { kind: 'garbage' };
  if (buf.length < HEADER_LEN) return { kind: 'need-more' };
  if (!hasValidBacnetHeaderCrc(buf.subarray(2, 8))) return { kind: 'garbage' };
  const len = (buf[5]! << 8) | buf[6]!;
  if (len > MAX_DATA) return { kind: 'garbage' };
  const total = HEADER_LEN + (len ? len + 2 : 0);
  if (buf.length < total) return { kind: 'need-more' };
  return { kind: 'frame', length: total, crcOk: parseMstpFrame(buf.subarray(0, total)).dataCrcOk };
}
