import { profibusFcs } from '../../crc/checksum8';

/**
 * PROFIBUS FDL telegrams (IEC 61158 type 3 / EN 50170), as used by PROFIBUS DP. 8E1 on the wire.
 *   SD1 10 DA SA FC FCS 16            fixed length, no data
 *   SD2 68 LE LE 68 DA SA FC [DSAP SSAP] data… FCS 16
 *   SD3 A2 DA SA FC d1…d8 FCS 16      fixed length, 8 data bytes
 *   SD4 DC DA SA                      token
 *   SC  E5                            short acknowledge
 */

export const SD1 = 0x10;
export const SD2 = 0x68;
export const SD3 = 0xa2;
export const SD4 = 0xdc;
export const SC = 0xe5;
export const ED = 0x16;

export type TelegramKind = 'SD1' | 'SD2' | 'SD3' | 'SD4' | 'SC';

export interface Telegram {
  kind: TelegramKind;
  /** Destination / source station address (0–127) and whether the SAP-extension bit was set. */
  dest: number | null;
  src: number | null;
  destExt: boolean;
  srcExt: boolean;
  /** Function code byte (SD1/2/3). */
  fc: number | null;
  dsap: number | null;
  ssap: number | null;
  /** Data after the SAPs (SD2) or the 8 data bytes (SD3). */
  data: Uint8Array;
}

export const REQUEST_FUNCTIONS: Record<number, string> = {
  0: 'Time event',
  3: 'SDA low',
  4: 'SDN low',
  5: 'SDA high',
  6: 'SDN high',
  9: 'Request FDL status',
  12: 'SRD low',
  13: 'SRD high',
  14: 'Request identification',
  15: 'Request LSAP status',
};
export const RESPONSE_FUNCTIONS: Record<number, string> = {
  0: 'OK',
  1: 'User error',
  2: 'No resource',
  3: 'Service not activated',
  8: 'Data low',
  9: 'No response data',
  10: 'Data high',
  12: 'Data low, resource shortage',
  13: 'Data high, resource shortage',
};
const STATION_TYPES = ['slave', 'master not ready', 'master ready', 'master in ring'];

export const isRequestFc = (fc: number) => !!(fc & 0x40);

export function describeFc(fc: number): string {
  if (isRequestFc(fc)) {
    const fn = REQUEST_FUNCTIONS[fc & 0x0f] ?? `function ${fc & 0x0f}`;
    const bits = fc & 0x10 ? ` FCV, FCB=${fc & 0x20 ? 1 : 0}` : '';
    return `${fn}${bits}`;
  }
  return `${RESPONSE_FUNCTIONS[fc & 0x0f] ?? `function ${fc & 0x0f}`} (${STATION_TYPES[(fc >> 4) & 3]})`;
}

/** Request functions that are answered (with data, or with a short acknowledge for SDA). */
export const expectsAnswer = (fc: number): boolean =>
  isRequestFc(fc) && [3, 5, 9, 12, 13, 14, 15].includes(fc & 0x0f);

export const fcRequest = (fn: number, fcb = false, fcv = true): number =>
  0x40 | (fcb ? 0x20 : 0) | (fcv ? 0x10 : 0) | (fn & 0x0f);

export interface BuildInput {
  kind: TelegramKind;
  dest?: number;
  src?: number;
  fc?: number;
  dsap?: number;
  ssap?: number;
  data?: Uint8Array;
}

export function buildTelegram(t: BuildInput): Uint8Array {
  const data = t.data ?? new Uint8Array(0);
  const hasSap = t.dsap !== undefined && t.ssap !== undefined;
  const da = ((t.dest ?? 0) & 0x7f) | (hasSap ? 0x80 : 0);
  const sa = ((t.src ?? 0) & 0x7f) | (hasSap ? 0x80 : 0);
  switch (t.kind) {
    case 'SC':
      return Uint8Array.of(SC);
    case 'SD4':
      return Uint8Array.of(SD4, da & 0x7f, sa & 0x7f);
    case 'SD1': {
      const body = [da & 0x7f, sa & 0x7f, t.fc ?? 0];
      return Uint8Array.of(SD1, ...body, profibusFcs(Uint8Array.from(body)), ED);
    }
    case 'SD3': {
      if (data.length !== 8) throw new RangeError('SD3 carries exactly 8 data bytes');
      const body = [da & 0x7f, sa & 0x7f, t.fc ?? 0, ...data];
      return Uint8Array.of(SD3, ...body, profibusFcs(Uint8Array.from(body)), ED);
    }
    default: {
      const body = [
        da,
        sa,
        t.fc ?? 0,
        ...(hasSap ? [t.dsap! & 0xff, t.ssap! & 0xff] : []),
        ...data,
      ];
      if (body.length > 249) throw new RangeError('SD2 carries at most 246 data bytes');
      return Uint8Array.of(
        SD2,
        body.length,
        body.length,
        SD2,
        ...body,
        profibusFcs(Uint8Array.from(body)),
        ED,
      );
    }
  }
}

export interface TelegramParse {
  ok: boolean;
  reason?: string;
  /** Checksum and end delimiter are good (always true for SD4 and SC, which have neither). */
  integrityOk: boolean;
  telegram: Telegram | null;
  length: number;
}

const EMPTY: TelegramParse = { ok: false, integrityOk: false, telegram: null, length: 0 };

/** Never throws. Bytes after the telegram are ignored. */
export function parseTelegram(b: Uint8Array): TelegramParse {
  if (b.length === 0) return { ...EMPTY, reason: 'Empty' };
  const bare = (kind: TelegramKind): Telegram => ({
    kind,
    dest: null,
    src: null,
    destExt: false,
    srcExt: false,
    fc: null,
    dsap: null,
    ssap: null,
    data: new Uint8Array(0),
  });
  switch (b[0]) {
    case SC:
      return { ok: true, integrityOk: true, telegram: bare('SC'), length: 1 };
    case SD4:
      if (b.length < 3) return { ...EMPTY, reason: 'Incomplete token (3 bytes)' };
      return {
        ok: true,
        integrityOk: true,
        telegram: { ...bare('SD4'), dest: b[1]! & 0x7f, src: b[2]! & 0x7f },
        length: 3,
      };
    case SD1:
    case SD3: {
      const kind = b[0] === SD1 ? 'SD1' : 'SD3';
      const total = kind === 'SD1' ? 6 : 14;
      if (b.length < total)
        return { ...EMPTY, reason: `Incomplete ${kind} (${b.length} of ${total} bytes)` };
      const fcs = profibusFcs(b.subarray(1, total - 2));
      const ok = fcs === b[total - 2] && b[total - 1] === ED;
      return {
        ok: true,
        integrityOk: ok,
        reason:
          fcs !== b[total - 2]
            ? 'Checksum mismatch'
            : b[total - 1] !== ED
              ? 'Missing end delimiter 16'
              : undefined,
        telegram: {
          ...bare(kind),
          dest: b[1]! & 0x7f,
          src: b[2]! & 0x7f,
          fc: b[3]!,
          data: kind === 'SD3' ? b.slice(4, 12) : new Uint8Array(0),
        },
        length: total,
      };
    }
    case SD2: {
      if (b.length < 4) return { ...EMPTY, reason: 'Incomplete SD2 header' };
      const le = b[1]!;
      if (le !== b[2] || b[3] !== SD2)
        return { ...EMPTY, reason: 'SD2 length bytes or second 68 do not match' };
      if (le < 3) return { ...EMPTY, reason: `SD2 length ${le} is below 3` };
      const total = le + 6;
      if (b.length < total)
        return {
          ...EMPTY,
          length: total,
          reason: `Incomplete SD2 (${b.length} of ${total} bytes)`,
        };
      const da = b[4]!;
      const sa = b[5]!;
      const sap = !!(da & 0x80) && !!(sa & 0x80);
      if (sap && le < 5) return { ...EMPTY, reason: 'SD2 with SAPs is shorter than 5 bytes' };
      const fcs = profibusFcs(b.subarray(4, 4 + le));
      const ok = fcs === b[4 + le] && b[5 + le] === ED;
      return {
        ok: true,
        integrityOk: ok,
        reason:
          fcs !== b[4 + le]
            ? 'Checksum mismatch'
            : b[5 + le] !== ED
              ? 'Missing end delimiter 16'
              : undefined,
        telegram: {
          kind: 'SD2',
          dest: da & 0x7f,
          src: sa & 0x7f,
          destExt: !!(da & 0x80),
          srcExt: !!(sa & 0x80),
          fc: b[6]!,
          dsap: sap ? b[7]! : null,
          ssap: sap ? b[8]! : null,
          data: b.slice(sap ? 9 : 7, 4 + le),
        },
        length: total,
      };
    }
    default:
      return {
        ...EMPTY,
        reason: `0x${b[0]!.toString(16).toUpperCase()} is not a PROFIBUS start delimiter`,
      };
  }
}

export const hasValidTelegram = (b: Uint8Array): boolean => {
  const p = parseTelegram(b);
  return p.ok && p.integrityOk && p.length === b.length;
};

export type TelegramProbe =
  { kind: 'need-more' } | { kind: 'garbage' } | { kind: 'frame'; length: number; crcOk: boolean };

export function probeTelegram(buf: Uint8Array): TelegramProbe {
  if (buf.length === 0) return { kind: 'need-more' };
  let total: number;
  switch (buf[0]) {
    case SC:
      total = 1;
      break;
    case SD4:
      total = 3;
      break;
    case SD1:
      total = 6;
      break;
    case SD3:
      total = 14;
      break;
    case SD2: {
      if (buf.length >= 2 && (buf[1]! < 3 || buf[1]! > 249)) return { kind: 'garbage' };
      if (buf.length >= 3 && buf[2] !== buf[1]) return { kind: 'garbage' };
      if (buf.length >= 4 && buf[3] !== SD2) return { kind: 'garbage' };
      if (buf.length < 4) return { kind: 'need-more' };
      total = buf[1]! + 6;
      break;
    }
    default:
      return { kind: 'garbage' };
  }
  if (buf.length < total) return { kind: 'need-more' };
  return { kind: 'frame', length: total, crcOk: parseTelegram(buf.subarray(0, total)).integrityOk };
}
