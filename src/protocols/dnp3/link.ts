import { crc16DnpBytes, crc16Dnp } from '../../crc/crc16dnp';

/** DNP3 data link layer (IEEE 1815, serial): `05 64 LEN CTRL DEST SRC CRC` + 16-byte data blocks each followed by a CRC. */

export const START = [0x05, 0x64] as const;
export const HEADER_LEN = 10; // start(2) len ctrl dest(2) src(2) crc(2)
export const BLOCK = 16;
export const MAX_USER_DATA = 250;
export const BROADCAST = 0xffff;

export const PRIMARY_FUNCTIONS: Record<number, string> = {
  0: 'Reset link states',
  2: 'Test link states',
  3: 'Confirmed user data',
  4: 'Unconfirmed user data',
  9: 'Request link status',
};
export const SECONDARY_FUNCTIONS: Record<number, string> = {
  0: 'ACK',
  1: 'NACK',
  11: 'Link status',
  15: 'Link service not supported',
};

export interface LinkControl {
  /** True: frame sent by the master station. */
  dir: boolean;
  /** True: primary (initiating) frame. */
  prm: boolean;
  /** Primary: frame count bit. Secondary: unused. */
  fcb: boolean;
  /** Primary: frame count valid. Secondary: data flow control (DFC). */
  fcvDfc: boolean;
  fn: number;
}

export const packControl = (c: LinkControl): number =>
  (c.dir ? 0x80 : 0) |
  (c.prm ? 0x40 : 0) |
  (c.prm && c.fcb ? 0x20 : 0) |
  (c.fcvDfc ? 0x10 : 0) |
  (c.fn & 0x0f);

export const unpackControl = (b: number): LinkControl => ({
  dir: !!(b & 0x80),
  prm: !!(b & 0x40),
  fcb: !!(b & 0x20),
  fcvDfc: !!(b & 0x10),
  fn: b & 0x0f,
});

export const linkFunctionName = (c: LinkControl): string =>
  (c.prm ? PRIMARY_FUNCTIONS : SECONDARY_FUNCTIONS)[c.fn] ?? `function ${c.fn}`;

/** Total bytes on the wire for a frame whose LEN field is `len` (5 + user data), or null if LEN < 5. */
export function frameLength(len: number): number | null {
  if (len < 5) return null;
  const user = len - 5;
  return HEADER_LEN + user + 2 * Math.ceil(user / BLOCK);
}

export interface LinkFrameInput {
  control: LinkControl;
  dest: number;
  src: number;
  userData?: Uint8Array;
}

/** Build one link frame. User data is at most 250 bytes (split larger payloads first). */
export function buildLinkFrame(f: LinkFrameInput): Uint8Array {
  const data = f.userData ?? new Uint8Array(0);
  if (data.length > MAX_USER_DATA) throw new RangeError('DNP3 link user data is at most 250 bytes');
  const head = [
    START[0],
    START[1],
    5 + data.length,
    packControl(f.control),
    f.dest & 0xff,
    f.dest >> 8,
    f.src & 0xff,
    f.src >> 8,
  ];
  const out: number[] = [...head, ...crc16DnpBytes(Uint8Array.from(head))];
  for (let o = 0; o < data.length; o += BLOCK) {
    const block = data.subarray(o, o + BLOCK);
    out.push(...block, ...crc16DnpBytes(block));
  }
  return Uint8Array.from(out);
}

export interface LinkParse {
  /** The bytes make a complete frame with a valid start, length and header CRC. */
  ok: boolean;
  reason?: string;
  headerCrcOk: boolean;
  /** Every data block CRC is good (true when there is no data). */
  dataCrcOk: boolean;
  /** Indexes of data blocks whose CRC failed. */
  badBlocks: number[];
  control: LinkControl | null;
  dest: number;
  src: number;
  /** User data with the block CRCs removed (also from blocks with a bad CRC). */
  userData: Uint8Array;
  /** Bytes the frame occupies (the input may hold more). */
  length: number;
}

const EMPTY: LinkParse = {
  ok: false,
  headerCrcOk: false,
  dataCrcOk: false,
  badBlocks: [],
  control: null,
  dest: 0,
  src: 0,
  userData: new Uint8Array(0),
  length: 0,
};

/** Never throws. */
export function parseLinkFrame(b: Uint8Array): LinkParse {
  if (b.length < HEADER_LEN) return { ...EMPTY, reason: 'Shorter than a link header (10 bytes)' };
  if (b[0] !== START[0] || b[1] !== START[1])
    return { ...EMPTY, reason: 'Does not start with 05 64' };
  const total = frameLength(b[2]!);
  if (total === null) return { ...EMPTY, reason: `Length field ${b[2]} is below the minimum of 5` };
  const headerCrcOk = (crc16Dnp(b.subarray(0, 8)) & 0xffff) === (b[8]! | (b[9]! << 8));
  const base = {
    ...EMPTY,
    headerCrcOk,
    control: unpackControl(b[3]!),
    dest: b[4]! | (b[5]! << 8),
    src: b[6]! | (b[7]! << 8),
    length: total,
  };
  if (b.length < total) return { ...base, reason: `Incomplete: ${b.length} of ${total} bytes` };
  const user: number[] = [];
  const bad: number[] = [];
  let pos = HEADER_LEN;
  for (let left = b[2]! - 5, blk = 0; left > 0; blk++) {
    const n = Math.min(BLOCK, left);
    const block = b.subarray(pos, pos + n);
    const crc = b[pos + n]! | (b[pos + n + 1]! << 8);
    if ((crc16Dnp(block) & 0xffff) !== crc) bad.push(blk);
    user.push(...block);
    pos += n + 2;
    left -= n;
  }
  return {
    ...base,
    ok: headerCrcOk,
    reason: headerCrcOk ? undefined : 'Header CRC mismatch',
    dataCrcOk: bad.length === 0,
    badBlocks: bad,
    userData: Uint8Array.from(user),
  };
}

export const hasValidLinkCrcs = (b: Uint8Array): boolean => {
  const p = parseLinkFrame(b);
  return p.ok && p.dataCrcOk && p.length === b.length;
};

/** What a frame finder needs: is the start of `buf` a frame? */
export type LinkProbe =
  { kind: 'need-more' } | { kind: 'garbage' } | { kind: 'frame'; length: number; crcOk: boolean };

export function probeLinkFrame(buf: Uint8Array): LinkProbe {
  if (buf.length >= 1 && buf[0] !== START[0]) return { kind: 'garbage' };
  if (buf.length >= 2 && buf[1] !== START[1]) return { kind: 'garbage' };
  if (buf.length < HEADER_LEN) return { kind: 'need-more' };
  const total = frameLength(buf[2]!);
  if (total === null) return { kind: 'garbage' };
  // A bad header CRC means the length can't be trusted: resynchronise instead.
  if ((crc16Dnp(buf.subarray(0, 8)) & 0xffff) !== (buf[8]! | (buf[9]! << 8)))
    return { kind: 'garbage' };
  if (buf.length < total) return { kind: 'need-more' };
  return { kind: 'frame', length: total, crcOk: parseLinkFrame(buf.subarray(0, total)).dataCrcOk };
}
