import { xor8 } from '../crc/checksum8';
import {
  FieldError,
  type FieldSpan,
  type FieldsSchema,
  type ParsedFrame,
  type ProtocolPlugin,
} from './types';

export const PELCO_D_ID = 'pelco-d';
export const PELCO_P_ID = 'pelco-p';

interface Action {
  value: number;
  label: string;
  cmd1: number;
  cmd2: number;
  /** Which speed fields apply. */
  pan?: boolean;
  tilt?: boolean;
  /** The preset number travels in the tilt-speed byte. */
  preset?: boolean;
}

/** Bit assignments are shared by Pelco-D and Pelco-P. */
export const ACTIONS: readonly Action[] = [
  { value: 0, label: 'Stop', cmd1: 0x00, cmd2: 0x00 },
  { value: 1, label: 'Pan right', cmd1: 0x00, cmd2: 0x02, pan: true },
  { value: 2, label: 'Pan left', cmd1: 0x00, cmd2: 0x04, pan: true },
  { value: 3, label: 'Tilt up', cmd1: 0x00, cmd2: 0x08, tilt: true },
  { value: 4, label: 'Tilt down', cmd1: 0x00, cmd2: 0x10, tilt: true },
  { value: 5, label: 'Up + right', cmd1: 0x00, cmd2: 0x0a, pan: true, tilt: true },
  { value: 6, label: 'Up + left', cmd1: 0x00, cmd2: 0x0c, pan: true, tilt: true },
  { value: 7, label: 'Down + right', cmd1: 0x00, cmd2: 0x12, pan: true, tilt: true },
  { value: 8, label: 'Down + left', cmd1: 0x00, cmd2: 0x14, pan: true, tilt: true },
  { value: 9, label: 'Zoom in (tele)', cmd1: 0x00, cmd2: 0x20 },
  { value: 10, label: 'Zoom out (wide)', cmd1: 0x00, cmd2: 0x40 },
  { value: 11, label: 'Focus near', cmd1: 0x01, cmd2: 0x00 },
  { value: 12, label: 'Focus far', cmd1: 0x00, cmd2: 0x80 },
  { value: 13, label: 'Iris open', cmd1: 0x02, cmd2: 0x00 },
  { value: 14, label: 'Iris close', cmd1: 0x04, cmd2: 0x00 },
  { value: 15, label: 'Set preset', cmd1: 0x00, cmd2: 0x03, preset: true },
  { value: 16, label: 'Call preset', cmd1: 0x00, cmd2: 0x07, preset: true },
  { value: 17, label: 'Clear preset', cmd1: 0x00, cmd2: 0x05, preset: true },
];
const RAW = 18;

const ids = (f: (a: Action) => boolean | undefined) => ACTIONS.filter(f).map((a) => a.value);

function schemaFor(kind: 'D' | 'P'): FieldsSchema {
  return {
    type: 'object',
    properties: {
      address: {
        type: 'integer',
        title: 'Camera address',
        minimum: 0,
        maximum: kind === 'D' ? 255 : 31,
        default: kind === 'D' ? 1 : 0,
        description:
          kind === 'D'
            ? 'Sent as-is (1–255, 0 = all on some devices).'
            : 'Sent as-is, 0–31 (camera 1 is usually 0).',
      },
      action: {
        type: 'integer',
        title: 'Action',
        minimum: 0,
        maximum: RAW,
        default: 0,
        'x-options': [
          ...ACTIONS.map((a) => ({ value: a.value, label: a.label })),
          { value: RAW, label: 'Raw bytes…' },
        ],
      },
      panSpeed: {
        type: 'integer',
        title: 'Pan speed',
        minimum: 0,
        maximum: 255,
        default: 32,
        description: '0x00–0x3F, 0xFF = turbo (255).',
        'x-showWhen': { action: ids((a) => a.pan) },
      },
      tiltSpeed: {
        type: 'integer',
        title: 'Tilt speed',
        minimum: 0,
        maximum: 63,
        default: 32,
        description: '0x00–0x3F.',
        'x-showWhen': { action: ids((a) => a.tilt) },
      },
      preset: {
        type: 'integer',
        title: 'Preset number',
        minimum: 1,
        maximum: 255,
        default: 1,
        'x-showWhen': { action: ids((a) => a.preset) },
      },
      cmd1: {
        type: 'integer',
        title: 'Command 1',
        minimum: 0,
        maximum: 255,
        default: 0,
        'x-showWhen': { action: [RAW] },
      },
      cmd2: {
        type: 'integer',
        title: 'Command 2',
        minimum: 0,
        maximum: 255,
        default: 0,
        'x-showWhen': { action: [RAW] },
      },
      data1: {
        type: 'integer',
        title: 'Data 1 (pan speed)',
        minimum: 0,
        maximum: 255,
        default: 0,
        'x-showWhen': { action: [RAW] },
      },
      data2: {
        type: 'integer',
        title: 'Data 2 (tilt speed)',
        minimum: 0,
        maximum: 255,
        default: 0,
        'x-showWhen': { action: [RAW] },
      },
    },
  };
}

const byte = (
  f: Record<string, unknown>,
  key: string,
  lo: number,
  hi: number,
  label = key,
): number => {
  const v = f[key];
  if (typeof v !== 'number' || !Number.isInteger(v) || v < lo || v > hi) {
    throw new FieldError(key, `${label} must be a whole number from ${lo} to ${hi}`);
  }
  return v;
};

/** The four payload bytes for a set of fields: command 1, command 2, data 1, data 2. */
export function payload(
  f: Record<string, unknown>,
  panMax = 255,
  tiltMax = 63,
): [number, number, number, number] {
  const action = byte(f, 'action', 0, RAW, 'Action');
  if (action === RAW) {
    return [
      byte(f, 'cmd1', 0, 255, 'Command 1'),
      byte(f, 'cmd2', 0, 255, 'Command 2'),
      byte(f, 'data1', 0, 255, 'Data 1'),
      byte(f, 'data2', 0, 255, 'Data 2'),
    ];
  }
  const a = ACTIONS[action];
  if (!a) throw new FieldError('action', 'Unknown action');
  const pan = a.pan ? byte(f, 'panSpeed', 0, panMax, 'Pan speed') : 0;
  const tilt = a.tilt
    ? byte(f, 'tiltSpeed', 0, tiltMax, 'Tilt speed')
    : a.preset
      ? byte(f, 'preset', 1, 255, 'Preset')
      : 0;
  return [a.cmd1, a.cmd2, pan, tilt];
}

const sum8 = (b: Uint8Array) => b.reduce((s, x) => (s + x) & 0xff, 0);

export function buildD(f: Record<string, unknown>): Uint8Array {
  const address = byte(f, 'address', 0, 255, 'Camera address');
  const [c1, c2, d1, d2] = payload(f);
  const body = Uint8Array.of(address, c1, c2, d1, d2);
  return Uint8Array.of(0xff, ...body, sum8(body));
}

export function buildP(f: Record<string, unknown>): Uint8Array {
  const address = byte(f, 'address', 0, 31, 'Camera address');
  const [c1, c2, d1, d2] = payload(f);
  const head = Uint8Array.of(0xa0, address, c1, c2, d1, d2, 0xaf);
  return Uint8Array.of(...head, xor8(head));
}

const hex2 = (n: number) => n.toString(16).toUpperCase().padStart(2, '0');

/** What the command bytes mean, as a list of action names (movement bits can combine). */
export function describeCommand(
  c1: number,
  c2: number,
  d1: number,
  d2: number,
): { action: number; text: string } {
  const exact = ACTIONS.find((a) => a.cmd1 === c1 && a.cmd2 === c2);
  if (exact) {
    let text = exact.label;
    if (exact.pan || exact.tilt) {
      const parts = [
        exact.pan ? `pan speed ${d1}` : '',
        exact.tilt ? `tilt speed ${d2}` : '',
      ].filter(Boolean);
      text += `, ${parts.join(', ')}`;
    }
    if (exact.preset) text += ` ${d2}`;
    return { action: exact.value, text };
  }
  return { action: RAW, text: `Command ${hex2(c1)} ${hex2(c2)}, data ${hex2(d1)} ${hex2(d2)}` };
}

function parseFrame(frame: Uint8Array, kind: 'D' | 'P'): ParsedFrame {
  const len = kind === 'D' ? 7 : 8;
  const label = kind === 'D' ? 'Pelco-D' : 'Pelco-P';
  const fail = (
    reason: string,
    fields: Record<string, unknown> = {},
    spans: FieldSpan[] = [],
  ): ParsedFrame => ({
    valid: false,
    integrityOk: false,
    reason,
    kind: 'unknown',
    summary: `${label}: ${reason}`,
    fields,
    spans,
  });
  try {
    if (frame.length !== len) return fail(`must be ${len} bytes, got ${frame.length}`);
    const sync = frame[0]!;
    const ok = kind === 'D' ? sync === 0xff : sync === 0xa0 && frame[6] === 0xaf;
    const body = kind === 'D' ? frame.subarray(1, 6) : frame.subarray(0, 7);
    const want = kind === 'D' ? sum8(body) : xor8(body);
    const got = frame[len - 1]!;
    const sumOk = want === got;
    const [address, c1, c2, d1, d2] =
      kind === 'D'
        ? [frame[1]!, frame[2]!, frame[3]!, frame[4]!, frame[5]!]
        : [frame[1]!, frame[2]!, frame[3]!, frame[4]!, frame[5]!];
    const d = describeCommand(c1, c2, d1, d2);
    const a = ACTIONS[d.action];
    const fields: Record<string, unknown> = {
      address,
      action: d.action,
      cmd1: c1,
      cmd2: c2,
      data1: d1,
      data2: d2,
    };
    if (a?.pan) fields.panSpeed = d1;
    if (a?.tilt) fields.tiltSpeed = d2;
    if (a?.preset) fields.preset = d2;
    const spans: FieldSpan[] = [
      { start: 0, end: 1, name: kind === 'D' ? 'sync' : 'stx', value: hex2(sync) },
      { start: 1, end: 2, name: 'address', value: String(address) },
      { start: 2, end: 3, name: 'command1', value: `0x${hex2(c1)}` },
      { start: 3, end: 4, name: 'command2', value: `0x${hex2(c2)}` },
      { start: 4, end: 5, name: 'data1', value: `0x${hex2(d1)}` },
      { start: 5, end: 6, name: 'data2', value: `0x${hex2(d2)}` },
    ];
    if (kind === 'P') spans.push({ start: 6, end: 7, name: 'etx', value: hex2(frame[6]!) });
    spans.push({
      start: len - 1,
      end: len,
      name: 'checksum',
      value: sumOk ? `${hex2(got)} (OK)` : `${hex2(got)} (BAD, expected ${hex2(want)})`,
    });
    const reason = !ok
      ? kind === 'D'
        ? 'first byte must be FF'
        : 'must start with A0 and have AF as byte 7'
      : !sumOk
        ? 'checksum mismatch'
        : undefined;
    return {
      valid: !reason,
      integrityOk: sumOk,
      reason,
      kind: 'request',
      summary: `${label} ${d.text} (address ${address})${reason ? ` — ${reason}` : ''}`,
      fields,
      spans,
    };
  } catch (e) {
    return fail(`parser error: ${e instanceof Error ? e.message : String(e)}`, {}, []);
  }
}

export const parseD = (frame: Uint8Array): ParsedFrame => parseFrame(frame, 'D');
export const parseP = (frame: Uint8Array): ParsedFrame => parseFrame(frame, 'P');

export const checkD = (f: Uint8Array): boolean =>
  f.length === 7 && f[0] === 0xff && sum8(f.subarray(1, 6)) === f[6];
export const checkP = (f: Uint8Array): boolean =>
  f.length === 8 && f[0] === 0xa0 && f[6] === 0xaf && xor8(f.subarray(0, 7)) === f[7];

export const pelcoD: ProtocolPlugin = {
  id: PELCO_D_ID,
  label: 'Pelco-D',
  framing: 'fixed',
  fieldsSchema: schemaFor('D'),
  build: buildD,
  parse: (f) => parseD(f),
  checkIntegrity: checkD,
  expectsResponse: () => false, // the camera does not answer commands
};

export const pelcoP: ProtocolPlugin = {
  id: PELCO_P_ID,
  label: 'Pelco-P',
  framing: 'fixed',
  fieldsSchema: schemaFor('P'),
  build: buildP,
  parse: (f) => parseP(f),
  checkIntegrity: checkP,
  expectsResponse: () => false,
};
