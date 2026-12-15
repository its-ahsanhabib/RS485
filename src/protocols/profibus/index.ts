import { parseHex } from '../../util/hex';
import {
  FieldError,
  type FieldSpan,
  type FieldsSchema,
  type ParsedFrame,
  type ProtocolPlugin,
} from '../types';
import { describeDp } from './dp';
import {
  buildTelegram,
  describeFc,
  expectsAnswer,
  fcRequest,
  hasValidTelegram,
  isRequestFc,
  parseTelegram,
  probeTelegram,
} from './telegram';

export const PROFIBUS_ID = 'profibus-dp';

export const MESSAGES = [
  { value: 0, label: 'Token (SD4)' },
  { value: 1, label: 'Request FDL status' },
  { value: 2, label: 'Data exchange (outputs)' },
  { value: 3, label: 'Slave diagnosis' },
  { value: 4, label: 'Set parameters (Set_Prm)' },
  { value: 5, label: 'Check configuration (Chk_Cfg)' },
  { value: 6, label: 'Global control' },
  { value: 7, label: 'Get configuration (Get_Cfg)' },
  { value: 8, label: 'Read inputs (Rd_Inp)' },
  { value: 9, label: 'Read outputs (Rd_Outp)' },
  { value: 10, label: 'Custom SD2 telegram…' },
] as const;
const IDS = (...v: number[]) => v;
const MASTER_SSAP = 62;

const fieldsSchema: FieldsSchema = {
  type: 'object',
  properties: {
    dest: { type: 'integer', title: 'Slave address', minimum: 0, maximum: 126, default: 3 },
    src: { type: 'integer', title: 'Master address', minimum: 0, maximum: 126, default: 2 },
    message: {
      type: 'integer',
      title: 'Message',
      minimum: 0,
      maximum: 10,
      default: 1,
      'x-options': MESSAGES.map((m) => ({ value: m.value, label: m.label })),
    },
    fcb: {
      type: 'boolean',
      title: 'Frame count bit (FCB)',
      default: false,
      'x-showWhen': { message: IDS(1, 2, 3, 4, 5, 7, 8, 9, 10) },
    },
    fcv: {
      type: 'boolean',
      title: 'Frame count valid (FCV)',
      default: true,
      'x-showWhen': { message: IDS(2, 3, 4, 5, 7, 8, 9, 10) },
    },
    data: {
      type: 'string',
      title: 'Data (hex)',
      'x-format': 'hex',
      default: '',
      description: 'Output bytes, configuration bytes, or the telegram data.',
      'x-showWhen': { message: IDS(2, 5, 10) },
    },
    identNumber: {
      type: 'integer',
      title: 'Ident number',
      minimum: 0,
      maximum: 65535,
      default: 0x1234,
      'x-showWhen': { message: IDS(4) },
    },
    watchdog: {
      type: 'boolean',
      title: 'Watchdog on',
      default: false,
      'x-showWhen': { message: IDS(4) },
    },
    wdFact: {
      type: 'integer',
      title: 'Watchdog factor',
      minimum: 1,
      maximum: 255,
      default: 10,
      'x-showWhen': { message: IDS(4) },
    },
    minTsdr: {
      type: 'integer',
      title: 'Min TSDR (bit times)',
      minimum: 0,
      maximum: 255,
      default: 11,
      'x-showWhen': { message: IDS(4) },
    },
    userPrm: {
      type: 'string',
      title: 'User parameters (hex)',
      'x-format': 'hex',
      default: '',
      'x-showWhen': { message: IDS(4) },
    },
    command: {
      type: 'integer',
      title: 'Command',
      minimum: 0,
      maximum: 255,
      default: 0x02,
      description:
        'Clear_Data 02, Unfreeze 04, Freeze 08, Unsync 10, Sync 20 (add them to combine).',
      'x-options': [
        { value: 0x02, label: 'Clear_Data' },
        { value: 0x04, label: 'Unfreeze' },
        { value: 0x08, label: 'Freeze' },
        { value: 0x10, label: 'Unsync' },
        { value: 0x20, label: 'Sync' },
      ],
      'x-showWhen': { message: IDS(6) },
    },
    group: {
      type: 'integer',
      title: 'Group select (0 = all)',
      minimum: 0,
      maximum: 255,
      default: 0,
      'x-showWhen': { message: IDS(6) },
    },
    functionCode: {
      type: 'integer',
      title: 'Function code byte',
      minimum: 0,
      maximum: 255,
      default: 0x5d,
      'x-showWhen': { message: IDS(10) },
    },
    dsap: {
      type: 'integer',
      title: 'Destination SAP',
      minimum: 0,
      maximum: 127,
      default: 62,
      'x-showWhen': { message: IDS(10) },
    },
    ssap: {
      type: 'integer',
      title: 'Source SAP',
      minimum: 0,
      maximum: 127,
      default: 62,
      'x-showWhen': { message: IDS(10) },
    },
    useSap: {
      type: 'boolean',
      title: 'Include SAPs',
      default: true,
      'x-showWhen': { message: IDS(10) },
    },
  },
};

const int = (f: Record<string, unknown>, k: string, lo: number, hi: number, d: number): number => {
  const v = f[k] === undefined || f[k] === '' ? d : Number(f[k]);
  if (!Number.isInteger(v) || v < lo || v > hi) throw new FieldError(k, `${k} must be ${lo}–${hi}`);
  return v;
};
const hexField = (f: Record<string, unknown>, k: string): Uint8Array => {
  const r = parseHex(String(f[k] ?? ''));
  if (r.error) throw new FieldError(k, r.error);
  return r.bytes;
};

function build(f: Record<string, unknown>): Uint8Array {
  const dest = int(f, 'dest', 0, 126, 3);
  const src = int(f, 'src', 0, 126, 2);
  const message = int(f, 'message', 0, 10, 1);
  const fcb = f.fcb === true;
  const fcv = f.fcv !== false;
  const srd = fcRequest(13, fcb, fcv);
  const sap = (dsap: number, data: Uint8Array = new Uint8Array(0)) =>
    buildTelegram({ kind: 'SD2', dest, src, fc: srd, dsap, ssap: MASTER_SSAP, data });
  switch (message) {
    case 0:
      return buildTelegram({ kind: 'SD4', dest, src });
    case 1:
      return buildTelegram({ kind: 'SD1', dest, src, fc: fcRequest(9, fcb, false) });
    case 2: {
      const d = hexField(f, 'data');
      return d.length === 0
        ? buildTelegram({ kind: 'SD1', dest, src, fc: srd })
        : buildTelegram({ kind: 'SD2', dest, src, fc: srd, data: d });
    }
    case 3:
      return sap(59);
    case 4: {
      const ident = int(f, 'identNumber', 0, 65535, 0x1234);
      const wd = int(f, 'wdFact', 1, 255, 10);
      const status = (f.watchdog ? 0x08 : 0) | 0x80; // Lock_Req: the master takes the slave
      return sap(
        61,
        Uint8Array.from([
          status,
          wd,
          1,
          int(f, 'minTsdr', 0, 255, 11),
          ident >> 8,
          ident & 0xff,
          0,
          ...hexField(f, 'userPrm'),
        ]),
      );
    }
    case 5:
      return sap(62, hexField(f, 'data'));
    case 6:
      return buildTelegram({
        kind: 'SD2',
        dest,
        src,
        fc: fcRequest(6, false, false),
        dsap: 60,
        ssap: MASTER_SSAP,
        data: Uint8Array.of(int(f, 'command', 0, 255, 2), int(f, 'group', 0, 255, 0)),
      });
    case 7:
      return sap(58);
    case 8:
      return sap(56);
    case 9:
      return sap(57);
    default: {
      const d = hexField(f, 'data');
      const fc = int(f, 'functionCode', 0, 255, 0x5d);
      if (f.useSap === false) return buildTelegram({ kind: 'SD2', dest, src, fc, data: d });
      return buildTelegram({
        kind: 'SD2',
        dest,
        src,
        fc,
        dsap: int(f, 'dsap', 0, 127, 62),
        ssap: int(f, 'ssap', 0, 127, 62),
        data: d,
      });
    }
  }
}

function parse(frame: Uint8Array): ParsedFrame {
  const p = parseTelegram(frame);
  const t = p.telegram;
  if (!p.ok || !t)
    return {
      valid: false,
      integrityOk: false,
      reason: p.reason ?? 'Not a PROFIBUS telegram',
      kind: 'unknown',
      summary: p.reason ?? 'Not a PROFIBUS telegram',
      fields: {},
      spans: [],
    };
  const fields: Record<string, unknown> = { telegram: t.kind };
  const spans: FieldSpan[] = [{ start: 0, end: 1, name: 'Start delimiter', value: t.kind }];
  if (t.kind === 'SC') {
    return {
      valid: true,
      integrityOk: true,
      kind: 'response',
      summary: 'Short acknowledge (E5)',
      fields,
      spans,
    };
  }
  Object.assign(fields, { dest: t.dest, src: t.src });
  if (t.kind === 'SD4') {
    spans.push(
      { start: 1, end: 2, name: 'Destination', value: String(t.dest) },
      { start: 2, end: 3, name: 'Source', value: String(t.src) },
    );
    return {
      valid: true,
      integrityOk: true,
      kind: 'request',
      summary: `Token ${t.src} → ${t.dest}`,
      fields,
      spans,
    };
  }
  const request = isRequestFc(t.fc!);
  fields.fc = t.fc;
  fields.function = describeFc(t.fc!);
  fields.request = request;
  let summary = `${request ? 'Master' : 'Slave'} ${t.src} → ${t.dest}: ${describeFc(t.fc!)}`;
  if (t.kind === 'SD2') {
    spans.push(
      { start: 1, end: 3, name: 'Length', value: String(frame[1]) },
      { start: 4, end: 5, name: 'Destination', value: `${t.dest}${t.destExt ? ' (+SAP)' : ''}` },
      { start: 5, end: 6, name: 'Source', value: `${t.src}${t.srcExt ? ' (+SAP)' : ''}` },
      { start: 6, end: 7, name: 'Function code', value: describeFc(t.fc!) },
    );
    if (t.dsap !== null)
      spans.push({ start: 7, end: 9, name: 'SAPs', value: `${t.dsap} → ${t.ssap}` });
    const dpStart = t.dsap !== null ? 9 : 7;
    if (t.data.length)
      spans.push({
        start: dpStart,
        end: dpStart + t.data.length,
        name: 'Data',
        value: `${t.data.length} bytes`,
      });
    const d = describeDp(request, t.dsap, t.ssap, t.data);
    Object.assign(fields, d.fields);
    summary += ` — ${d.text}`;
  } else if (t.kind === 'SD3') {
    summary += ' — 8 data bytes';
    fields.service = 'Data_Exchange';
  }
  const bad = p.integrityOk ? undefined : p.reason;
  return {
    valid: p.integrityOk && p.length === frame.length,
    integrityOk: p.integrityOk,
    reason: bad,
    kind: request ? 'request' : 'response',
    summary,
    fields,
    spans,
  };
}

export const profibusDp: ProtocolPlugin = {
  id: PROFIBUS_ID,
  label: 'PROFIBUS DP',
  framing: 'delimiter',
  fieldsSchema,
  build,
  parse,
  checkIntegrity: hasValidTelegram,
  expectsResponse: (req) => req.fields.fc !== undefined && expectsAnswer(Number(req.fields.fc)),
  pair(req, res) {
    if (!res.valid || res.kind !== 'response') return false;
    // A short acknowledge has no addresses; any other answer must come back from the station we asked.
    return (
      res.fields.src === undefined ||
      (res.fields.src === req.fields.dest && res.fields.dest === req.fields.src)
    );
  },
  expectedResponseLength(buf) {
    const pr = probeTelegram(buf);
    return pr.kind === 'frame' ? pr.length : pr.kind === 'need-more' ? null : 'unknown';
  },
};
