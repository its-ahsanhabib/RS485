import { crc16Step, hasValidCrc16Modbus } from '../crc/crc16modbus';

/** Longest Modbus RTU frame (ADU) on the wire. */
export const MAX_RTU_FRAME = 256;
/** Smallest frame: address, function, CRC. */
export const MIN_RTU_FRAME = 4;
/** Larger blobs are not searched (bounds the work to ~O(n × 256)). */
export const MAX_SPLIT_BYTES = 1024;

export interface SplitFrame {
  bytes: Uint8Array;
  /** CRC valid. `false` frames are kept, never dropped. */
  crcOk: boolean;
  /** This frame was cut out of a chunk that held several frames. */
  split: boolean;
}

/**
 * Does `len` match a frame length the function code at `buf[i + 1]` can have?
 * Exception 5; FC01–04 request 8 / response 5 + byte count; FC05/06 8; FC15/16 request 9 + byte
 * count / response 8; FC23 request 13 + byte count / response 5 + byte count.
 */
export function matchesKnownLength(buf: Uint8Array, i: number, len: number): boolean {
  const fc = buf[i + 1];
  if (fc === undefined) return false;
  const bc2 = buf[i + 2];
  if (fc & 0x80) return len === 5;
  switch (fc) {
    case 1:
    case 2:
    case 3:
    case 4:
      return len === 8 || (bc2 !== undefined && len === 5 + bc2);
    case 5:
    case 6:
      return len === 8;
    case 15:
    case 16: {
      const bc = buf[i + 6];
      return len === 8 || (bc !== undefined && len === 9 + bc);
    }
    case 23: {
      const bc = buf[i + 10];
      return (bc !== undefined && len === 13 + bc) || (bc2 !== undefined && len === 5 + bc2);
    }
    default:
      return false;
  }
}

/** Every length L (4..256) for which `buf[i..i+L)` ends in a valid CRC, ascending. */
function validLengths(buf: Uint8Array, i: number): number[] {
  const out: number[] = [];
  let crc = 0xffff;
  const end = Math.min(buf.length, i + MAX_RTU_FRAME);
  for (let k = i; k < end; k++) {
    crc = crc16Step(crc, buf[k]!);
    const len = k - i + 1;
    if (len >= MIN_RTU_FRAME && crc === 0) out.push(len);
  }
  return out;
}

const slice = (buf: Uint8Array, a: number, b: number) => buf.slice(a, b);

/**
 * Cut a chunk that may hold several back-to-back Modbus RTU frames into frames.
 *
 * 1. If the whole chunk is one valid frame, that's it.
 * 2. Otherwise look for a way to cover the whole chunk with CRC-valid frames (dynamic programming
 *    over start offsets, so a coincidental CRC match in the middle of a frame can't derail it),
 *    preferring split points that match the lengths the function code allows.
 * 3. If there is none (a frame was corrupted), keep every valid frame we can find, and return the
 *    unrecoverable bytes between them as frames with `crcOk: false`. Nothing is dropped.
 */
export function splitFrames(buf: Uint8Array): SplitFrame[] {
  const n = buf.length;
  if (n === 0) return [];
  if (hasValidCrc16Modbus(buf)) return [{ bytes: buf, crcOk: true, split: false }];
  if (n < 2 * MIN_RTU_FRAME || n > MAX_SPLIT_BYTES)
    return [{ bytes: buf, crcOk: false, split: false }];

  // resolvable[i]: [i, n) can be covered exactly by valid frames. choice[i]: length to take at i.
  const resolvable = new Uint8Array(n + 1);
  const choice = new Uint16Array(n + 1);
  resolvable[n] = 1;
  const candsAt: Array<number[] | undefined> = new Array<number[] | undefined>(n);
  const cands = (i: number) => (candsAt[i] ??= validLengths(buf, i));
  const pick = (i: number, onlyResolvable: boolean): number => {
    const list = cands(i).filter((l) => !onlyResolvable || resolvable[i + l]);
    return list.find((l) => matchesKnownLength(buf, i, l)) ?? list[0] ?? 0;
  };
  for (let i = n - MIN_RTU_FRAME; i >= 0; i--) {
    const l = pick(i, true);
    if (l) {
      resolvable[i] = 1;
      choice[i] = l;
    }
  }

  const out: SplitFrame[] = [];
  if (resolvable[0]) {
    for (let i = 0; i < n; i += choice[i]!)
      out.push({ bytes: slice(buf, i, i + choice[i]!), crcOk: true, split: true });
    return out.length === 1 ? [{ ...out[0]!, split: false }] : out;
  }

  // Tolerant pass.
  let i = 0;
  while (i < n) {
    let j = i;
    while (j <= n - MIN_RTU_FRAME && cands(j).length === 0) j++;
    if (j > n - MIN_RTU_FRAME) {
      out.push({ bytes: slice(buf, i, n), crcOk: false, split: out.length > 0 });
      break;
    }
    if (j > i) out.push({ bytes: slice(buf, i, j), crcOk: false, split: true });
    const l = resolvable[j + 0] ? choice[j]! : pick(j, false);
    // prefer a length after which the rest is resolvable, then a known length, then the shortest
    const best = cands(j).find((c) => resolvable[j + c] && matchesKnownLength(buf, j, c)) ?? l;
    out.push({ bytes: slice(buf, j, j + best), crcOk: true, split: true });
    i = j + best;
  }
  if (out.length === 1) out[0] = { ...out[0]!, split: false };
  return out;
}
