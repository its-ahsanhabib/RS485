import { parseHex } from '../../util/hex';
import {
  FieldError,
  type FieldSpan,
  type FieldsSchema,
  type ParsedFrame,
  type ProtocolPlugin,
} from '../types';
import {
  describeBlock,
  functionName,
  iinNames,
  isResponseFunction,
  objectHeader,
  packAppControl,
  parseFragment,
  parseSegment,
  segmentFragment,
} from './application';
import {
  buildLinkFrame,
  frameLength,
  hasValidLinkCrcs,
  linkFunctionName,
  parseLinkFrame,
  type LinkControl,
} from './link';

export const DNP3_ID = 'dnp3';

const ALL = 0x06; // qualifier: all objects
const classRead = (...v: number[]) => v.flatMap((x) => objectHeader(60, x, ALL));

interface Message {
  value: number;
  label: string;
  /** Primary link function when no application data is carried. */
  link?: number;
  /** Application function and the object headers that follow. */
  fn?: number;
  objects?: number[];
}

export const MESSAGES: readonly Message[] = [
  {
    value: 0,
    label: 'Integrity poll (class 1, 2, 3, then 0)',
    fn: 1,
    objects: classRead(2, 3, 4, 1),
  },
  { value: 1, label: 'Read static data (class 0)', fn: 1, objects: classRead(1) },
  { value: 2, label: 'Read event data (class 1, 2, 3)', fn: 1, objects: classRead(2, 3, 4) },
  { value: 3, label: 'Read class 1 events', fn: 1, objects: classRead(2) },
  { value: 4, label: 'Read class 2 events', fn: 1, objects: classRead(3) },
  { value: 5, label: 'Read class 3 events', fn: 1, objects: classRead(4) },
  { value: 6, label: 'Read all binary inputs (g1v0)', fn: 1, objects: objectHeader(1, 0, ALL) },
  { value: 7, label: 'Read all analog inputs (g30v0)', fn: 1, objects: objectHeader(30, 0, ALL) },
  { value: 8, label: 'Read all counters (g20v0)', fn: 1, objects: objectHeader(20, 0, ALL) },
  { value: 9, label: 'Confirm', fn: 0, objects: [] },
  { value: 10, label: 'Cold restart', fn: 13, objects: [] },
  { value: 11, label: 'Warm restart', fn: 14, objects: [] },
  { value: 12, label: 'Enable unsolicited (class 1, 2, 3)', fn: 20, objects: classRead(2, 3, 4) },
  { value: 13, label: 'Disable unsolicited (class 1, 2, 3)', fn: 21, objects: classRead(2, 3, 4) },
  { value: 14, label: 'Delay measurement', fn: 23, objects: [] },
  { value: 15, label: 'Link: request link status', link: 9 },
  { value: 16, label: 'Link: reset link states', link: 0 },
  { value: 17, label: 'Link: test link states', link: 2 },
  { value: 18, label: 'Custom application message…' },
];
const CUSTOM = 18;
const APP_IDS = MESSAGES.filter((m) => m.fn !== undefined).map((m) => m.value);

const fieldsSchema: FieldsSchema = {
  type: 'object',
  properties: {
    dest: {
      type: 'integer',
      title: 'Outstation address',
      minimum: 0,
      maximum: 65535,
      default: 10,
      description: '0–65519 are device addresses, 65532–65535 broadcast (65535 = all).',
    },
    src: {
      type: 'integer',
      title: 'Master address',
      minimum: 0,
      maximum: 65535,
      default: 1,
    },
    message: {
      type: 'integer',
      title: 'Message',
      minimum: 0,
      maximum: CUSTOM,
      default: 0,
      'x-options': MESSAGES.map((m) => ({ value: m.value, label: m.label })),
    },
    seq: {
      type: 'integer',
      title: 'Application sequence',
      minimum: 0,
      maximum: 15,
      default: 0,
      description: 'The outstation echoes it in its response. Use a new value for each request.',
      'x-showWhen': { message: [...APP_IDS, CUSTOM] },
    },
    function: {
      type: 'integer',
      title: 'Application function code',
      minimum: 0,
      maximum: 127,
      default: 1,
      'x-showWhen': { message: [CUSTOM] },
    },
    objects: {
      type: 'string',
      title: 'Object headers (hex)',
      'x-format': 'hex',
      default: '3C 02 06',
      description: 'Group, variation, qualifier, range… exactly as sent.',
      'x-showWhen': { message: [CUSTOM] },
    },
  },
};

const int = (f: Record<string, unknown>, k: string, lo: number, hi: number, d: number): number => {
  const v = f[k] === undefined || f[k] === '' ? d : Number(f[k]);
  if (!Number.isInteger(v) || v < lo || v > hi) throw new FieldError(k, `${k} must be ${lo}–${hi}`);
  return v;
};

function build(f: Record<string, unknown>): Uint8Array {
  const dest = int(f, 'dest', 0, 65535, 10);
  const src = int(f, 'src', 0, 65535, 1);
  const message = int(f, 'message', 0, CUSTOM, 0);
  const m = MESSAGES[message]!;
  const master = (fn: number, withData: boolean): LinkControl => ({
    dir: true,
    prm: true,
    fcb: false,
    fcvDfc: false,
    fn: withData ? 4 : fn,
  });
  if (m.link !== undefined) return buildLinkFrame({ control: master(m.link, false), dest, src });
  const seq = int(f, 'seq', 0, 15, 0);
  let fn = m.fn!;
  let objects = m.objects ?? [];
  if (message === CUSTOM) {
    fn = int(f, 'function', 0, 127, 1);
    const r = parseHex(String(f.objects ?? ''));
    if (r.error) throw new FieldError('objects', r.error);
    objects = [...r.bytes];
  }
  const app = Uint8Array.from([
    packAppControl({ fir: true, fin: true, con: false, uns: false, seq }),
    fn,
    ...objects,
  ]);
  const segs = segmentFragment(app);
  if (segs.length > 1) throw new FieldError('objects', 'The request is too long for one frame');
  return buildLinkFrame({ control: master(4, true), dest, src, userData: segs[0]! });
}

function parse(frame: Uint8Array): ParsedFrame {
  const bad = (reason: string, extra: Partial<ParsedFrame> = {}): ParsedFrame => ({
    valid: false,
    integrityOk: false,
    reason,
    kind: 'unknown',
    summary: reason,
    fields: {},
    spans: [],
    ...extra,
  });
  const p = parseLinkFrame(frame);
  if (!p.control) return bad(p.reason ?? 'Not a DNP3 frame');
  const c = p.control;
  const integrityOk = p.headerCrcOk && p.dataCrcOk;
  const spans: FieldSpan[] = [
    { start: 0, end: 2, name: 'Start', value: '05 64' },
    { start: 2, end: 3, name: 'Length', value: String(frame[2]) },
    {
      start: 3,
      end: 4,
      name: 'Link control',
      value: `${c.dir ? 'from master' : 'from outstation'}, ${linkFunctionName(c)}`,
    },
    { start: 4, end: 6, name: 'Destination', value: String(p.dest) },
    { start: 6, end: 8, name: 'Source', value: String(p.src) },
    { start: 8, end: 10, name: 'Header CRC', value: p.headerCrcOk ? 'ok' : 'BAD' },
  ];
  const fields: Record<string, unknown> = {
    dest: p.dest,
    src: p.src,
    dir: c.dir ? 'master' : 'outstation',
    linkFunction: linkFunctionName(c),
  };
  // data block CRCs show up as their own spans
  let pos = 10;
  const total = frame[2]! - 5;
  for (let left = total, blk = 0; left > 0; blk++) {
    const n = Math.min(16, left);
    spans.push({ start: pos, end: pos + n, name: `Data block ${blk}`, value: `${n} bytes` });
    spans.push({
      start: pos + n,
      end: pos + n + 2,
      name: `Block ${blk} CRC`,
      value: p.badBlocks.includes(blk) ? 'BAD' : 'ok',
    });
    pos += n + 2;
    left -= n;
  }
  const fail = !p.ok
    ? p.reason
    : !p.dataCrcOk
      ? `Data CRC mismatch in block ${p.badBlocks.join(', ')}`
      : undefined;
  const trailing = frame.length > p.length;
  const reason =
    fail ?? (trailing ? `${frame.length - p.length} extra byte(s) after the frame` : undefined);
  let summary = `${c.dir ? 'Master' : 'Outstation'} ${p.src} → ${p.dest}: ${linkFunctionName(c)}`;
  let outKind: ParsedFrame['kind'] = c.dir ? 'request' : 'response';
  if (!c.prm) outKind = 'response';
  const seg = p.ok ? parseSegment(p.userData) : null;
  if (seg) {
    fields.transport = { fir: seg.fir, fin: seg.fin, seq: seg.seq };
    spans.push({
      start: 10,
      end: 11,
      name: 'Transport',
      value: `${seg.fir ? 'FIR ' : ''}${seg.fin ? 'FIN ' : ''}seq ${seg.seq}`.trim(),
    });
    if (seg.fir && seg.fin) {
      const app = parseFragment(seg.payload);
      if (app) {
        fields.function = app.fn;
        fields.functionName = functionName(app.fn);
        fields.appSeq = app.control.seq;
        if (app.iin) fields.iin = iinNames(app.iin[0], app.iin[1]);
        fields.objects = app.objects.blocks.map(describeBlock);
        const blocks = app.objects.blocks.map(describeBlock).join('; ');
        summary = `${functionName(app.fn)} seq ${app.control.seq}${blocks ? ' ' + blocks : ''}${
          app.iin && iinNames(app.iin[0], app.iin[1]).length
            ? ` [IIN: ${iinNames(app.iin[0], app.iin[1]).join(', ')}]`
            : ''
        } (${p.src} → ${p.dest})`;
        outKind = isResponseFunction(app.fn) ? 'response' : 'request';
        spans.push({
          start: 11,
          end: 12,
          name: 'Application control',
          value: `seq ${app.control.seq}`,
        });
        spans.push({
          start: 12,
          end: 13,
          name: 'Function',
          value: `${app.fn} (${functionName(app.fn)})`,
        });
        if (app.objects.problem) fields.note = app.objects.problem;
      }
    } else {
      summary += ` (transport segment ${seg.fir ? 'first' : seg.fin ? 'last' : 'middle'}, seq ${seg.seq})`;
    }
  }
  return {
    valid: !reason,
    integrityOk,
    reason,
    kind: outKind,
    summary,
    fields,
    spans,
  };
}

export const dnp3: ProtocolPlugin = {
  id: DNP3_ID,
  label: 'DNP3 (serial)',
  framing: 'delimiter',
  fieldsSchema,
  build,
  parse,
  checkIntegrity: (frame) => hasValidLinkCrcs(frame),
  expectsResponse(req) {
    const dest = Number(req.fields.dest);
    if (dest >= 0xfffc) return false; // broadcast
    return req.fields.function !== 0 && req.fields.function !== 6 && req.fields.function !== 8;
  },
  pair(req, res) {
    if (res.fields.src !== req.fields.dest || res.fields.dest !== req.fields.src) return false;
    if (req.fields.function === undefined) return res.fields.function === undefined; // link request ↔ link reply
    return res.fields.appSeq === req.fields.appSeq && Number(res.fields.function) >= 129;
  },
  expectedResponseLength(buf) {
    if (buf.length >= 1 && buf[0] !== 0x05) return 'unknown';
    if (buf.length >= 2 && buf[1] !== 0x64) return 'unknown';
    if (buf.length < 3) return null;
    return frameLength(buf[2]!) ?? 'unknown';
  },
};
