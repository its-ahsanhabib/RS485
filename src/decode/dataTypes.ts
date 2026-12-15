export type DataType = 'u16' | 'i16' | 'u32' | 'i32' | 'f32' | 'f64';
/**
 * Byte order of a multi-register value as it appears on the wire (each register is big-endian):
 * ABCD = big-endian, BADC = bytes swapped inside each register, CDAB = registers swapped,
 * DCBA = fully reversed (little-endian).
 */
export type WordOrder = 'ABCD' | 'BADC' | 'CDAB' | 'DCBA';

export const DATA_TYPES: readonly DataType[] = ['u16', 'i16', 'u32', 'i32', 'f32', 'f64'];
export const WORD_ORDERS: readonly WordOrder[] = ['ABCD', 'BADC', 'CDAB', 'DCBA'];

/** Registers (16-bit words) a value of each type occupies. */
export const TYPE_WORDS: Record<DataType, number> = {
  u16: 1,
  i16: 1,
  u32: 2,
  i32: 2,
  f32: 2,
  f64: 4,
};

export function registersToBytes(regs: ArrayLike<number>): Uint8Array {
  const out = new Uint8Array(regs.length * 2);
  for (let i = 0; i < regs.length; i++) {
    out[i * 2] = (regs[i]! >> 8) & 0xff;
    out[i * 2 + 1] = regs[i]! & 0xff;
  }
  return out;
}

export function bytesToRegisters(bytes: Uint8Array): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < bytes.length; i += 2) out.push((bytes[i]! << 8) | bytes[i + 1]!);
  return out;
}

/** Convert between wire order and big-endian. Every order is its own inverse. */
export function reorder(bytes: Uint8Array, order: WordOrder): Uint8Array {
  const n = bytes.length;
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    switch (order) {
      case 'ABCD':
        out[i] = bytes[i]!;
        break;
      case 'BADC':
        out[i] = bytes[i ^ 1]!;
        break;
      case 'CDAB': // reverse the order of the 16-bit words
        out[i] = bytes[n - 2 - (i & ~1) + (i & 1)]!;
        break;
      case 'DCBA':
        out[i] = bytes[n - 1 - i]!;
        break;
    }
  }
  return out;
}

/** Decode one value from `TYPE_WORDS[type]` registers. Throws RangeError if too few registers. */
export function decodeValue(
  regs: ArrayLike<number>,
  type: DataType,
  order: WordOrder = 'ABCD',
): number {
  const words = TYPE_WORDS[type];
  if (regs.length < words) throw new RangeError(`${type} needs ${words} register(s)`);
  const bytes = reorder(registersToBytes(Array.from(regs).slice(0, words)), order);
  const dv = new DataView(bytes.buffer);
  switch (type) {
    case 'u16':
      return dv.getUint16(0, false);
    case 'i16':
      return dv.getInt16(0, false);
    case 'u32':
      return dv.getUint32(0, false);
    case 'i32':
      return dv.getInt32(0, false);
    case 'f32':
      return dv.getFloat32(0, false);
    case 'f64':
      return dv.getFloat64(0, false);
  }
}

/** Encode a value into registers (inverse of decodeValue). Throws RangeError for out-of-range ints. */
export function encodeValue(value: number, type: DataType, order: WordOrder = 'ABCD'): number[] {
  const dv = new DataView(new ArrayBuffer(TYPE_WORDS[type] * 2));
  const range = (lo: number, hi: number) => {
    if (!Number.isInteger(value) || value < lo || value > hi) {
      throw new RangeError(`${value} is not a valid ${type}`);
    }
  };
  switch (type) {
    case 'u16':
      range(0, 0xffff);
      dv.setUint16(0, value, false);
      break;
    case 'i16':
      range(-0x8000, 0x7fff);
      dv.setInt16(0, value, false);
      break;
    case 'u32':
      range(0, 0xffffffff);
      dv.setUint32(0, value, false);
      break;
    case 'i32':
      range(-0x80000000, 0x7fffffff);
      dv.setInt32(0, value, false);
      break;
    case 'f32':
      dv.setFloat32(0, value, false);
      break;
    case 'f64':
      dv.setFloat64(0, value, false);
      break;
  }
  return bytesToRegisters(reorder(new Uint8Array(dv.buffer), order));
}

export function formatValue(v: number, type: DataType): string {
  if (Number.isNaN(v)) return 'NaN';
  if (!Number.isFinite(v)) return v > 0 ? 'Infinity' : '-Infinity';
  if (type === 'f32') return String(Number(v.toPrecision(7)));
  if (type === 'f64') return String(Number(v.toPrecision(15)));
  return String(v);
}

export interface DecodedRow {
  /** Offset of the first register of this value within the block. */
  index: number;
  words: number;
  /** The raw registers as hex, in wire order, e.g. `42F6 E979`. */
  raw: string;
  /** null when the block ends in the middle of a value. */
  value: number | null;
  text: string;
}

/** Split a register block into consecutive values of `type`. */
export function decodeRegisterBlock(
  regs: ArrayLike<number>,
  type: DataType,
  order: WordOrder = 'ABCD',
): DecodedRow[] {
  const words = TYPE_WORDS[type];
  const rows: DecodedRow[] = [];
  for (let i = 0; i < regs.length; i += words) {
    const chunk = Array.from(regs).slice(i, i + words);
    const raw = chunk.map((r) => r.toString(16).toUpperCase().padStart(4, '0')).join(' ');
    if (chunk.length < words) {
      rows.push({ index: i, words: chunk.length, raw, value: null, text: 'incomplete' });
    } else {
      const value = decodeValue(chunk, type, order);
      rows.push({ index: i, words, raw, value, text: formatValue(value, type) });
    }
  }
  return rows;
}
