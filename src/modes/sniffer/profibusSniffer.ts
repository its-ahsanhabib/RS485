import { profibusDp } from '../../protocols/profibus';
import {
  describeFc,
  expectsAnswer,
  parseTelegram,
  probeTelegram,
} from '../../protocols/profibus/telegram';
import { LengthFinder } from '../../framing/frameFinder';
import type { ParsedFrame } from '../../protocols/types';
import type { Analysis } from './analyzer';
import type { SnifferProtocol } from './snifferProtocols';

/**
 * PROFIBUS DP: telegrams are found by their delimiter and length, so no silence timing is needed
 * (set the port to 8E1 and the bus rate, e.g. 187500 or 1500000 baud). A request is paired with the
 * next answer from the station it addressed; a short acknowledge (E5) has no address and pairs with
 * the pending request. Tokens are shown.
 */
export const profibusSniffer: SnifferProtocol = {
  id: 'profibus-dp',
  label: 'PROFIBUS DP',
  description: 'Found by delimiter and length; decodes DP services. Use 8E1 and the bus baud rate',
  captureProtocolId: 'profibus-dp',
  columns: { address: 'Station', function: 'FC' },
  usesGap: false,
  createFinder: (c) => new LengthFinder({ ...c, probe: probeTelegram }),
  createAnalyzer() {
    let pending: { n: number; parsed: ParsedFrame } | null = null;
    return {
      reset: () => (pending = null),
      analyze(n, bytes, crcOk): Analysis {
        const none = { slave: null, fc: null, pairN: null, orphan: false, fields: null };
        const p = parseTelegram(bytes);
        if (!p.ok || !p.telegram || !crcOk)
          return { ...none, kind: 'unknown', summary: p.reason ?? 'Damaged telegram' };
        const t = p.telegram;
        const parsed = profibusDp.parse(bytes);
        const base = {
          fc: t.fc,
          summary: parsed.summary,
          fields: parsed.fields as Record<string, unknown>,
        };
        if (parsed.kind === 'request') {
          pending = t.fc !== null && expectsAnswer(t.fc) ? { n, parsed } : null;
          return { ...base, kind: 'request', slave: t.dest, pairN: null, orphan: false };
        }
        const req = pending;
        const ok = !!req && !!profibusDp.pair?.(req.parsed, parsed);
        if (ok) pending = null;
        return { ...base, kind: 'response', slave: t.src, pairN: ok ? req!.n : null, orphan: !ok };
      },
    };
  },
  checkIntegrity: profibusDp.checkIntegrity,
  inspect: (bytes) => profibusDp.parse(bytes),
  functionLabel: (code) => describeFc(code),
};
