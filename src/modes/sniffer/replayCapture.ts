import { parseHex } from '../../util/hex';
import type { CaptureFrame } from '../../store/types';
import type { SniffFrame } from './pipeline';
import type { SnifferProtocol } from './snifferProtocols';

/**
 * Run the raw frames of a saved capture through a protocol's analyzer again, exactly as live traffic
 * is analysed: checksums are re-checked, requests and responses re-paired. Used to view a capture
 * offline. `n` is the index within `frames`.
 */
export function analyzeCapture(
  frames: readonly CaptureFrame[],
  protocol: SnifferProtocol,
): Array<{ frame: SniffFrame; decoded: Record<string, unknown> | null }> {
  const analyzer = protocol.createAnalyzer();
  const out: Array<{ frame: SniffFrame; decoded: Record<string, unknown> | null }> = [];
  let prevT: number | null = null;
  frames.forEach((cf, i) => {
    const bytes = parseHex(cf.hex).bytes;
    const crcOk = protocol.checkIntegrity(bytes);
    const a = analyzer.analyze(i, bytes, crcOk);
    out.push({
      decoded: a.fields,
      frame: {
        n: i,
        t: cf.t,
        dt: prevT === null ? null : cf.t - prevT,
        hex: cf.hex,
        len: bytes.length,
        crcOk,
        kind: a.kind,
        slave: a.slave,
        fc: a.fc,
        summary: a.summary,
        pairN: a.pairN,
        orphan: a.orphan,
        split: false,
        joined: false,
      },
    });
    prevT = cf.t;
  });
  return out;
}
