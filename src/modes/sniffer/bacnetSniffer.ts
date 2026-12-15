import { bacnetMstp } from '../../protocols/bacnet';
import { FRAME_TYPES, parseMstpFrame, probeMstpFrame } from '../../protocols/bacnet/mstp';
import { LengthFinder } from '../../framing/frameFinder';
import type { ParsedFrame } from '../../protocols/types';
import type { Analysis } from './analyzer';
import type { SnifferProtocol } from './snifferProtocols';

/**
 * BACnet MS/TP: frames are found by the preamble, the header CRC and the length field. Token passing
 * is shown too (it is most of the traffic), so a poll-for-master or a data-expecting-reply frame is a
 * "request" and its answer is paired with it; tokens and broadcasts pair with nothing.
 */
export const bacnetSniffer: SnifferProtocol = {
  id: 'bacnet-mstp',
  label: 'BACnet MS/TP',
  description: 'Found by the 55 FF preamble, header CRC and length; decodes tokens, NPDU and APDU',
  captureProtocolId: 'bacnet-mstp',
  columns: { address: 'MAC', function: 'Type' },
  usesGap: false,
  createFinder: (c) => new LengthFinder({ ...c, probe: probeMstpFrame }),
  createAnalyzer() {
    const pending = new Map<string, { n: number; parsed: ParsedFrame }>();
    return {
      reset: () => pending.clear(),
      analyze(n, bytes, crcOk): Analysis {
        const none = { slave: null, fc: null, pairN: null, orphan: false, fields: null };
        const p = parseMstpFrame(bytes);
        if (!p.ok || !crcOk)
          return { ...none, kind: 'unknown', summary: p.reason ?? 'Damaged frame' };
        const parsed = bacnetMstp.parse(bytes);
        const base = {
          fc: p.type,
          summary: parsed.summary,
          fields: parsed.fields as Record<string, unknown>,
        };
        if (parsed.kind === 'request') {
          if (bacnetMstp.expectsResponse?.(parsed))
            pending.set(`${p.src}>${p.dest}`, { n, parsed });
          return {
            ...base,
            kind: 'request',
            slave: p.dest === 255 ? null : p.dest,
            pairN: null,
            orphan: false,
          };
        }
        const key = `${p.dest}>${p.src}`;
        const req = pending.get(key);
        const ok = !!req && !!bacnetMstp.pair?.(req.parsed, parsed);
        if (req && ok) pending.delete(key);
        return { ...base, kind: 'response', slave: p.src, pairN: ok ? req!.n : null, orphan: !ok };
      },
    };
  },
  checkIntegrity: bacnetMstp.checkIntegrity,
  inspect: (bytes) => bacnetMstp.parse(bytes),
  functionLabel: (code) => FRAME_TYPES[code] ?? `type ${code}`,
};
