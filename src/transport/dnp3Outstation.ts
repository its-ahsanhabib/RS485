import {
  isResponseFunction,
  objectHeader,
  packAppControl,
  parseFragment,
  parseSegment,
  segmentFragment,
} from '../protocols/dnp3/application';
import { buildLinkFrame, parseLinkFrame, type LinkControl } from '../protocols/dnp3/link';

export interface OutstationOptions {
  /** Link address this outstation answers to. Default 10. */
  address?: number;
}

const BINARY = [true, false, true, true];
const COUNTERS = [1000, 2];

/**
 * A scripted DNP3 outstation for the Demo port and for tests: answers link-status / reset / test, and
 * application READs of static data (binary inputs g1, analog inputs g30, counters g20, class 0 poll),
 * empty event classes, restarts, (un)solicited enables and delay measurement. Everything else gets
 * "function code not supported" in the IIN, as a real device does.
 */
export class Dnp3Outstation {
  readonly address: number;
  /** Counts up on every read so a polling master sees movement. */
  private reads = 0;
  private lastFragment: number | null = null;

  constructor(opts: OutstationOptions = {}) {
    this.address = opts.address ?? 10;
  }

  /** Bytes the outstation sends back for `frame` (possibly several link frames), or null for silence. */
  handle(frame: Uint8Array): Uint8Array | null {
    const p = parseLinkFrame(frame);
    if (!p.ok || !p.dataCrcOk || !p.control || !p.control.dir || !p.control.prm) return null;
    const broadcast = p.dest >= 0xfffc;
    if (p.dest !== this.address && !broadcast) return null;
    const reply = (fn: number, userData?: Uint8Array) =>
      buildLinkFrame({
        control: { dir: false, prm: false, fcb: false, fcvDfc: false, fn },
        dest: p.src,
        src: this.address,
        userData,
      });
    switch (p.control.fn) {
      case 0: // reset link states
      case 2: // test link states
        return broadcast ? null : reply(0);
      case 9:
        return broadcast ? null : reply(11);
      case 3: {
        // confirmed user data: ACK, then the answer
        const ack = reply(0);
        const answer = this.application(p.userData, p.src, broadcast);
        return answer ? concat(ack, answer) : ack;
      }
      case 4:
        return this.application(p.userData, p.src, broadcast);
      default:
        return broadcast ? null : reply(15);
    }
  }

  private application(userData: Uint8Array, master: number, broadcast: boolean): Uint8Array | null {
    const seg = parseSegment(userData);
    if (!seg || !(seg.fir && seg.fin)) return null; // the demo only takes single-segment requests
    const frag = parseFragment(seg.payload);
    if (!frag || isResponseFunction(frag.fn)) return null;
    if (frag.fn === 0 || broadcast) return null; // CONFIRM and broadcasts are never answered
    let iin2 = 0;
    const objects: number[] = [];
    switch (frag.fn) {
      case 1: // READ
        for (const b of frag.objects.blocks) {
          const everything = (b.qualifier & 0x0f) === 6;
          if (b.group === 60) {
            if (b.variation === 1) objects.push(...this.staticData());
            // class 1-3 events: none queued
          } else if (everything && (b.group === 1 || b.group === 30 || b.group === 20)) {
            objects.push(...this.group(b.group));
          } else {
            iin2 |= 0x02; // object unknown
          }
        }
        if (frag.objects.problem) iin2 |= 0x04;
        this.reads++;
        break;
      case 13:
      case 14:
      case 20:
      case 21:
        break; // accepted, nothing to return
      case 23:
        objects.push(...objectHeader(52, 2, 0x07, [1]), 0, 0); // delay measurement: 0 ms
        break;
      default:
        iin2 |= 0x01;
    }
    const app = Uint8Array.from([
      packAppControl({ fir: true, fin: true, con: false, uns: false, seq: frag.control.seq }),
      129,
      0,
      iin2,
      ...objects,
    ]);
    const control: LinkControl = { dir: false, prm: true, fcb: false, fcvDfc: false, fn: 4 };
    this.lastFragment = frag.control.seq;
    let tseq = seg.seq;
    const out = segmentFragment(app, 0).map((s) => {
      const hdr = (s[0]! & 0xc0) | (tseq++ & 0x3f);
      return buildLinkFrame({
        control,
        dest: master,
        src: this.address,
        userData: Uint8Array.from([hdr, ...s.subarray(1)]),
      });
    });
    return concat(...out);
  }

  /** The last application sequence number answered (for tests). */
  get lastSeq(): number | null {
    return this.lastFragment;
  }

  private group(g: number): number[] {
    if (g === 1) {
      return [
        ...objectHeader(1, 2, 0x00, [0, BINARY.length - 1]),
        ...BINARY.map((v) => (v ? 0x81 : 0x01)),
      ];
    }
    if (g === 30) {
      const vals = [230 * 10 + (this.reads % 10), -5, 32767];
      return [
        ...objectHeader(30, 2, 0x00, [0, vals.length - 1]),
        ...vals.flatMap((v) => [0x01, v & 0xff, (v >> 8) & 0xff]),
      ];
    }
    const vals = [COUNTERS[0]! + this.reads, COUNTERS[1]!];
    return [
      ...objectHeader(20, 1, 0x00, [0, vals.length - 1]),
      ...vals.flatMap((v) => [
        0x01,
        v & 0xff,
        (v >> 8) & 0xff,
        (v >> 16) & 0xff,
        (v >>> 24) & 0xff,
      ]),
    ];
  }

  private staticData(): number[] {
    return [...this.group(1), ...this.group(30), ...this.group(20)];
  }
}

const concat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};
