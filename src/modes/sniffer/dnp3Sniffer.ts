import { dnp3 } from '../../protocols/dnp3';
import {
  FUNCTIONS,
  functionName,
  isResponseFunction,
  parseFragment,
} from '../../protocols/dnp3/application';
import { hasValidLinkCrcs, parseLinkFrame, probeLinkFrame } from '../../protocols/dnp3/link';
import { LengthFinder } from '../../framing/frameFinder';
import type { Analysis } from './analyzer';
import type { SnifferProtocol } from './snifferProtocols';

/**
 * DNP3 serial: frames are found by their length field, so no silence timing is needed. Each frame is
 * decoded alone; a multi-frame application fragment is reassembled per (source, destination) so the
 * function and objects show on its first frame. A response pairs with the last request that went the
 * other way with the same application sequence number.
 */
export const dnp3Sniffer: SnifferProtocol = {
  id: 'dnp3',
  label: 'DNP3 (serial)',
  description: 'Found by the link length field; decodes link, transport and application layers',
  captureProtocolId: 'dnp3',
  columns: { address: 'Outstation', function: 'Func' },
  usesGap: false,
  createFinder: (c) => new LengthFinder({ ...c, probe: probeLinkFrame }),
  createAnalyzer() {
    const pending = new Map<string, { n: number; seq: number | null }>();
    const partial = new Map<string, number[]>();
    return {
      reset() {
        pending.clear();
        partial.clear();
      },
      analyze(n, bytes, crcOk): Analysis {
        const none = { slave: null, fc: null, pairN: null, orphan: false, fields: null };
        const p = parseLinkFrame(bytes);
        if (!p.control || !p.ok || !crcOk) {
          return { ...none, kind: 'unknown', summary: p.reason ?? 'Damaged frame' };
        }
        const parsed = dnp3.parse(bytes);
        const master = p.control.dir;
        const outstation = master ? p.dest : p.src;
        const key = master ? `${p.src}>${p.dest}` : `${p.dest}>${p.src}`;
        // reassembly: a first segment of a long fragment is decoded when the whole is available
        let summary = parsed.summary;
        let fn = typeof parsed.fields.function === 'number' ? parsed.fields.function : null;
        let seq = typeof parsed.fields.appSeq === 'number' ? parsed.fields.appSeq : null;
        const t = parsed.fields.transport as { fir: boolean; fin: boolean } | undefined;
        if (t && !(t.fir && t.fin)) {
          const buf = t.fir ? [] : (partial.get(`${key}:${master}`) ?? []);
          buf.push(...p.userData.subarray(1));
          partial.set(`${key}:${master}`, buf);
          if (t.fin) {
            partial.delete(`${key}:${master}`);
            const frag = parseFragment(Uint8Array.from(buf));
            if (frag) {
              fn = frag.fn;
              seq = frag.control.seq;
              summary = `${functionName(frag.fn)} seq ${seq} (reassembled, ${buf.length} bytes)`;
            }
          }
        }
        const base = {
          slave: outstation,
          fc: fn,
          summary,
          fields: parsed.fields as Record<string, unknown>,
        };
        const isResponse = !master || (fn !== null && isResponseFunction(fn));
        if (!isResponse) {
          pending.set(key, { n, seq: fn === null ? null : seq });
          return { ...base, kind: 'request', pairN: null, orphan: false };
        }
        const req = pending.get(`${p.dest}>${p.src}`);
        const matches = req && (fn === null || req.seq === null || req.seq === seq);
        if (req && matches) pending.delete(`${p.dest}>${p.src}`);
        return {
          ...base,
          kind: 'response',
          pairN: req && matches ? req.n : null,
          orphan: !(req && matches),
        };
      },
    };
  },
  checkIntegrity: hasValidLinkCrcs,
  inspect: (bytes) => dnp3.parse(bytes),
  functionLabel: (code) => FUNCTIONS[code] ?? `function ${code}`,
};
