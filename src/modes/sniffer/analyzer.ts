import { modbusRtu } from '../../protocols/modbusRtu';
import type { ParsedFrame } from '../../protocols/types';
import { formatHex } from '../../util/hex';

export type SniffKind = 'request' | 'response' | 'exception' | 'unknown';

export interface Analysis {
  kind: SniffKind;
  slave: number | null;
  fc: number | null;
  summary: string;
  /** Sequence number of the request this response answers. */
  pairN: number | null;
  /** A response with no request to pair with (we joined mid-conversation, or the request was lost). */
  orphan: boolean;
  /** Decoded fields (JSON-safe), for the capture. */
  fields: Record<string, unknown> | null;
}

interface Pending {
  n: number;
  slave: number;
  fc: number;
  bytes: Uint8Array;
  parsed: ParsedFrame;
}

const MAX_PENDING = 64;

const same = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * Decide whether `bytes` (a CRC-valid frame) answers the pending request. Needed for the cases a
 * length rule can't settle: FC05/06 responses are identical to their requests, and an FC01/02
 * response with 3 data bytes is as long as a request.
 */
function answers(pend: Pending, bytes: Uint8Array): boolean {
  const f = pend.parsed.fields;
  const p = modbusRtu.parse(bytes, { direction: 'response', request: pend.parsed });
  const f2 = p.fields;
  switch (pend.fc) {
    case 1:
    case 2:
      return (
        typeof f.count === 'number' &&
        f2.byteCount === Math.ceil(f.count / 8) &&
        bytes.length === 5 + (f2.byteCount as number)
      );
    case 3:
    case 4:
      return (
        typeof f.count === 'number' &&
        f2.byteCount === f.count * 2 &&
        bytes.length === 5 + (f2.byteCount as number)
      );
    case 5:
    case 6:
      return same(bytes, pend.bytes);
    case 15:
    case 16:
      return bytes.length === 8 && f2.start === f.start && f2.count === f.count;
    case 23:
      return (
        typeof f.readCount === 'number' &&
        f2.byteCount === f.readCount * 2 &&
        bytes.length === 5 + (f2.byteCount as number)
      );
    default:
      return true; // unknown function: the next frame with the same function is taken as the answer
  }
}

/**
 * Classifies sniffed frames as request / response / exception and pairs each response with the
 * most recent matching request (same slave and function). The response then inherits the
 * request's start address, so its register values can be shown with addresses.
 */
export class FrameAnalyzer {
  private pending: Pending[] = [];

  reset(): void {
    this.pending = [];
  }

  analyze(n: number, bytes: Uint8Array, crcOk: boolean): Analysis {
    if (!crcOk || bytes.length < 4) {
      return {
        kind: 'unknown',
        slave: bytes[0] ?? null,
        fc: bytes[1] ?? null,
        summary: crcOk
          ? `Short frame: ${formatHex(bytes)}`
          : `Bad CRC or incomplete (${bytes.length} bytes)`,
        pairN: null,
        orphan: false,
        fields: null,
      };
    }
    const slave = bytes[0]!;
    const fc = bytes[1]!;
    const base = fc & 0x7f;
    let pendIdx = -1;
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const p = this.pending[i]!;
      if (p.slave === slave && p.fc === base) {
        pendIdx = i;
        break;
      }
    }
    const pend = pendIdx >= 0 ? this.pending[pendIdx]! : null;

    let isResponse: boolean;
    if (fc & 0x80) isResponse = true;
    else if (slave === 0)
      isResponse = false; // broadcast requests have no response
    else if (pend) isResponse = answers(pend, bytes);
    else {
      const guess = modbusRtu.parse(bytes, { direction: 'unknown' });
      isResponse = guess.kind !== 'request';
    }

    if (!isResponse) {
      const parsed = modbusRtu.parse(bytes, { direction: 'request' });
      if (slave !== 0) {
        this.pending = this.pending.filter((p) => !(p.slave === slave && p.fc === base));
        this.pending.push({ n, slave, fc: base, bytes, parsed });
        if (this.pending.length > MAX_PENDING) this.pending.shift();
      }
      return {
        kind: 'request',
        slave,
        fc,
        summary: parsed.summary,
        pairN: null,
        orphan: false,
        fields: parsed.fields,
      };
    }

    const parsed = modbusRtu.parse(bytes, { direction: 'response', request: pend?.parsed ?? null });
    if (pend) this.pending.splice(pendIdx, 1);
    return {
      kind: parsed.kind === 'exception' ? 'exception' : 'response',
      slave,
      fc,
      summary: pend ? parsed.summary : `${parsed.summary} (no matching request seen)`,
      pairN: pend ? pend.n : null,
      orphan: !pend,
      fields: parsed.fields,
    };
  }
}
