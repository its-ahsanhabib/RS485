/** DNP3 transport function and application layer (IEEE 1815): segments, fragments, object headers. */

export const FUNCTIONS: Record<number, string> = {
  0: 'CONFIRM',
  1: 'READ',
  2: 'WRITE',
  3: 'SELECT',
  4: 'OPERATE',
  5: 'DIRECT OPERATE',
  6: 'DIRECT OPERATE NO ACK',
  7: 'IMMEDIATE FREEZE',
  8: 'IMMEDIATE FREEZE NO ACK',
  9: 'FREEZE CLEAR',
  10: 'FREEZE CLEAR NO ACK',
  13: 'COLD RESTART',
  14: 'WARM RESTART',
  20: 'ENABLE UNSOLICITED',
  21: 'DISABLE UNSOLICITED',
  22: 'ASSIGN CLASS',
  23: 'DELAY MEASUREMENT',
  24: 'RECORD CURRENT TIME',
  129: 'RESPONSE',
  130: 'UNSOLICITED RESPONSE',
  131: 'AUTHENTICATION RESPONSE',
};
export const functionName = (fc: number): string => FUNCTIONS[fc] ?? `function ${fc}`;
export const isResponseFunction = (fc: number) => fc >= 129;

export const IIN1_BITS = [
  'All stations',
  'Class 1 events',
  'Class 2 events',
  'Class 3 events',
  'Need time',
  'Local control',
  'Device trouble',
  'Device restart',
];
export const IIN2_BITS = [
  'Function code not supported',
  'Object unknown',
  'Parameter error',
  'Event buffer overflow',
  'Already executing',
  'Configuration corrupt',
  'Reserved',
  'Reserved',
];
export const iinNames = (iin1: number, iin2: number): string[] => [
  ...IIN1_BITS.filter((_, i) => iin1 & (1 << i)),
  ...IIN2_BITS.filter((n, i) => iin2 & (1 << i) && n !== 'Reserved'),
];

// ---- transport function: 1 byte per link frame ---------------------------------------------------------

export interface Segment {
  fir: boolean;
  fin: boolean;
  seq: number;
  payload: Uint8Array;
}

export const parseSegment = (userData: Uint8Array): Segment | null =>
  userData.length < 1
    ? null
    : {
        fir: !!(userData[0]! & 0x40),
        fin: !!(userData[0]! & 0x80),
        seq: userData[0]! & 0x3f,
        payload: userData.subarray(1),
      };

/** Split an application fragment into transport segments (each at most 249 bytes of payload). */
export function segmentFragment(app: Uint8Array, firstSeq = 0, max = 249): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let o = 0, i = 0; o < app.length || i === 0; o += max, i++) {
    const part = app.subarray(o, o + max);
    const hdr = (o === 0 ? 0x40 : 0) | (o + max >= app.length ? 0x80 : 0) | ((firstSeq + i) & 0x3f);
    out.push(Uint8Array.from([hdr, ...part]));
    if (o + max >= app.length) break;
  }
  return out;
}

// ---- application header --------------------------------------------------------------------------------

export interface AppControl {
  fir: boolean;
  fin: boolean;
  con: boolean;
  uns: boolean;
  seq: number;
}
export const packAppControl = (c: AppControl): number =>
  (c.fir ? 0x80 : 0) |
  (c.fin ? 0x40 : 0) |
  (c.con ? 0x20 : 0) |
  (c.uns ? 0x10 : 0) |
  (c.seq & 0x0f);
export const unpackAppControl = (b: number): AppControl => ({
  fir: !!(b & 0x80),
  fin: !!(b & 0x40),
  con: !!(b & 0x20),
  uns: !!(b & 0x10),
  seq: b & 0x0f,
});

// ---- objects -------------------------------------------------------------------------------------------

/** Bytes per point for the objects we decode (fixed-size variations only). 0 = no data. */
const SIZES: Record<string, number> = {
  '1:2': 1,
  '2:1': 1,
  '2:2': 7,
  '2:3': 3,
  '10:2': 1,
  '12:1': 11,
  '20:1': 5,
  '20:2': 3,
  '20:5': 4,
  '20:6': 2,
  '21:1': 5,
  '21:2': 3,
  '21:9': 4,
  '21:10': 2,
  '22:1': 5,
  '22:2': 3,
  '22:5': 11,
  '22:6': 9,
  '30:1': 5,
  '30:2': 3,
  '30:3': 4,
  '30:4': 2,
  '30:5': 5,
  '30:6': 9,
  '32:1': 5,
  '32:2': 3,
  '32:3': 11,
  '32:4': 9,
  '32:5': 5,
  '32:6': 9,
  '32:7': 11,
  '32:8': 15,
  '50:1': 6,
  '51:1': 6,
  '51:2': 6,
  '52:1': 2,
  '52:2': 2,
  '60:1': 0,
  '60:2': 0,
  '60:3': 0,
  '60:4': 0,
};

/** Variations whose first byte is a quality-flags byte. */
const FLAGGED = new Set([
  '1:2',
  '2:1',
  '2:2',
  '2:3',
  '10:2',
  '20:1',
  '20:2',
  '21:1',
  '21:2',
  '22:1',
  '22:2',
  '22:5',
  '22:6',
  '30:1',
  '30:2',
  '30:5',
  '30:6',
  '32:1',
  '32:2',
  '32:3',
  '32:4',
  '32:5',
  '32:6',
  '32:7',
  '32:8',
]);

/** Kinds of points a master keeps: static groups 1/10/20/30 and their event groups 2/11/22/32. */
export type PointKind = 'binary' | 'binaryOutput' | 'counter' | 'analog';
const KIND_OF_GROUP: Record<number, [PointKind, boolean]> = {
  1: ['binary', false],
  2: ['binary', true],
  10: ['binaryOutput', false],
  11: ['binaryOutput', true],
  20: ['counter', false],
  22: ['counter', true],
  30: ['analog', false],
  32: ['analog', true],
};
export const pointKindOfGroup = (g: number): { kind: PointKind; event: boolean } | null => {
  const k = KIND_OF_GROUP[g];
  return k ? { kind: k[0], event: k[1] } : null;
};

const GROUP_NAMES: Record<number, string> = {
  1: 'Binary input',
  2: 'Binary input event',
  10: 'Binary output',
  12: 'Control relay output block',
  20: 'Counter',
  21: 'Frozen counter',
  22: 'Counter event',
  30: 'Analog input',
  32: 'Analog input event',
  50: 'Time and date',
  51: 'Common time of occurrence',
  52: 'Time delay',
  60: 'Class data',
  80: 'Internal indications',
};
const CLASS_NAMES: Record<number, string> = {
  1: 'class 0',
  2: 'class 1',
  3: 'class 2',
  4: 'class 3',
};

export const objectName = (g: number, v: number): string =>
  g === 60 && CLASS_NAMES[v]
    ? `Class data (${CLASS_NAMES[v]})`
    : `${GROUP_NAMES[g] ?? `Group ${g}`} g${g}v${v}`;

export interface Point {
  index: number | null;
  /** Decoded value; `null` when the variation is not decoded. */
  value: string | number | null;
  flags?: number;
}

export interface ObjectBlock {
  group: number;
  variation: number;
  qualifier: number;
  /** Start/stop or count, as text, e.g. `0..3`, `all`, `count 2`. */
  range: string;
  points: Point[];
  /** Offsets of this block in the fragment. */
  start: number;
  end: number;
}

export interface ObjectsParse {
  blocks: ObjectBlock[];
  /** Why decoding stopped early, if it did. */
  problem?: string;
}

const RANGE_SIZE: Record<number, number> = { 0: 1, 1: 2, 2: 4, 7: 1, 8: 2, 9: 4 };
const u = (b: Uint8Array, o: number, n: number) => {
  let v = 0;
  for (let i = n - 1; i >= 0; i--) v = v * 256 + b[o + i]!;
  return v;
};
const s = (b: Uint8Array, o: number, n: number) => {
  const v = u(b, o, n);
  return v >= 2 ** (8 * n - 1) ? v - 2 ** (8 * n) : v;
};

function decodeValue(g: number, v: number, b: Uint8Array, o: number): Point['value'] {
  switch (`${g}:${v}`) {
    case '1:2':
    case '2:1':
    case '2:2':
    case '2:3':
    case '10:2':
      return b[o]! & 0x80 ? 'ON' : 'OFF';
    case '20:1':
    case '21:1':
    case '22:1':
    case '22:5':
      return u(b, o + 1, 4);
    case '20:2':
    case '21:2':
    case '22:2':
    case '22:6':
      return u(b, o + 1, 2);
    case '20:5':
    case '21:9':
      return u(b, o, 4);
    case '20:6':
    case '21:10':
      return u(b, o, 2);
    case '30:1':
    case '32:1':
    case '32:3':
      return s(b, o + 1, 4);
    case '30:2':
    case '32:2':
    case '32:4':
      return s(b, o + 1, 2);
    case '30:3':
      return s(b, o, 4);
    case '30:4':
      return s(b, o, 2);
    case '30:6':
    case '32:6':
    case '32:8':
      return (
        Math.round(new DataView(b.buffer, b.byteOffset + o + 1, 8).getFloat64(0, true) * 1e6) / 1e6
      );
    case '32:5':
    case '32:7':
    case '30:5':
      return (
        Math.round(new DataView(b.buffer, b.byteOffset + o + 1, 4).getFloat32(0, true) * 1e4) / 1e4
      );
    case '52:1':
    case '52:2':
      return u(b, o, 2);
    case '50:1':
      return new Date(u(b, o, 6)).toISOString();
    default:
      return null;
  }
}

/**
 * Parse object headers + data from an application fragment, starting at `from` (after the function
 * code, and after the IIN in a response). Never throws; stops and reports at the first thing it can't size.
 */
export function parseObjects(b: Uint8Array, from: number): ObjectsParse {
  const blocks: ObjectBlock[] = [];
  let p = from;
  while (p < b.length) {
    if (p + 3 > b.length) return { blocks, problem: 'Truncated object header' };
    const group = b[p]!;
    const variation = b[p + 1]!;
    const qualifier = b[p + 2]!;
    const start = p;
    p += 3;
    const rangeCode = qualifier & 0x0f;
    const prefixCode = (qualifier >> 4) & 7;
    const prefixSize = prefixCode >= 1 && prefixCode <= 3 ? [0, 1, 2, 4][prefixCode]! : 0;
    let first = 0;
    let count = 0;
    let range = '';
    if (rangeCode === 6) {
      range = 'all';
    } else if (rangeCode <= 2) {
      const n = RANGE_SIZE[rangeCode]!;
      if (p + 2 * n > b.length) return { blocks, problem: 'Truncated range' };
      first = u(b, p, n);
      const last = u(b, p + n, n);
      count = last >= first ? last - first + 1 : 0;
      range = `${first}..${last}`;
      p += 2 * n;
    } else if (rangeCode >= 7 && rangeCode <= 9) {
      const n = RANGE_SIZE[rangeCode]!;
      if (p + n > b.length) return { blocks, problem: 'Truncated range' };
      count = u(b, p, n);
      range = `count ${count}`;
      p += n;
    } else {
      return { blocks, problem: `Qualifier ${hex(qualifier)} is not decoded` };
    }
    const block: ObjectBlock = { group, variation, qualifier, range, points: [], start, end: p };
    blocks.push(block);
    if (rangeCode === 6) continue; // a request for everything: no data follows
    // group 1/10 variation 1 are packed bits: one bit per point
    if ((group === 1 || group === 10 || group === 80) && variation === 1) {
      const bytes = Math.ceil(count / 8);
      if (p + bytes > b.length) return { blocks, problem: 'Truncated packed bits' };
      for (let i = 0; i < count; i++)
        block.points.push({
          index: first + i,
          value: b[p + (i >> 3)]! & (1 << (i & 7)) ? 'ON' : 'OFF',
        });
      p += bytes;
      block.end = p;
      continue;
    }
    const size = SIZES[`${group}:${variation}`];
    if (size === undefined) {
      return { blocks, problem: `Object g${group}v${variation} is not decoded` };
    }
    for (let i = 0; i < count; i++) {
      const need = prefixSize + size;
      if (p + need > b.length) return { blocks, problem: 'Truncated object data' };
      const index = prefixSize ? u(b, p, prefixSize) : first + i;
      const o = p + prefixSize;
      block.points.push({
        index,
        value: size ? decodeValue(group, variation, b, o) : null,
        ...(size && FLAGGED.has(`${group}:${variation}`) ? { flags: b[o]! } : {}),
      });
      p += need;
    }
    block.end = p;
  }
  return { blocks };
}

const hex = (n: number) => '0x' + n.toString(16).toUpperCase().padStart(2, '0');

export interface AppFragment {
  control: AppControl;
  fn: number;
  iin: [number, number] | null;
  objects: ObjectsParse;
  /** Offset where the objects start. */
  objectsAt: number;
}

export function parseFragment(b: Uint8Array): AppFragment | null {
  if (b.length < 2) return null;
  const fn = b[1]!;
  const resp = isResponseFunction(fn);
  if (resp && b.length < 4) return null;
  const at = resp ? 4 : 2;
  return {
    control: unpackAppControl(b[0]!),
    fn,
    iin: resp ? [b[2]!, b[3]!] : null,
    objects: parseObjects(b, at),
    objectsAt: at,
  };
}

export function describeBlock(o: ObjectBlock): string {
  const head = `${objectName(o.group, o.variation)} ${o.range}`;
  if (!o.points.length) return head;
  const shown = o.points.slice(0, 4).map((p) => `${p.index}=${p.value ?? '?'}`);
  return `${head}: ${shown.join(', ')}${o.points.length > 4 ? ` … (+${o.points.length - 4})` : ''}`;
}

/** Build an object header (no data): group, variation, qualifier, optional range bytes. */
export const objectHeader = (g: number, v: number, q: number, range: number[] = []): number[] => [
  g,
  v,
  q,
  ...range,
];
