import { parseFragment, parseSegment, type AppFragment } from '../../protocols/dnp3/application';
import { parseLinkFrame, probeLinkFrame, type LinkParse } from '../../protocols/dnp3/link';

export interface ReceivedFragment {
  /** Link addresses it travelled between. */
  src: number;
  dest: number;
  bytes: Uint8Array;
  app: AppFragment;
  /** Link frames it was assembled from. */
  segments: number;
}

export interface ReceiverStats {
  frames: number;
  /** Frames whose CRC failed, or bytes that started no frame. */
  bad: number;
  /** A segment arrived out of order or without its first: the fragment was dropped. */
  brokenFragments: number;
}

/**
 * Turns the bytes a master hears into complete application fragments: finds link frames by their length
 * (resynchronising after noise), drops frames with a bad CRC, and joins the transport segments of one
 * fragment. Only frames sent by an outstation are reported; the master's own transmissions (an adapter
 * that echoes) are ignored. Link-level answers (ACK, link status) go to `onLink`.
 */
export class Dnp3Receiver {
  private buf: Uint8Array = new Uint8Array(0);
  /** Fragments being put together, by source address. */
  private partial = new Map<number, { next: number; bytes: number[]; segments: number }>();
  readonly stats: ReceiverStats = { frames: 0, bad: 0, brokenFragments: 0 };

  constructor(
    private onFragment: (f: ReceivedFragment) => void,
    private onLink?: (p: LinkParse) => void,
  ) {}

  reset(): void {
    this.buf = new Uint8Array(0);
    this.partial.clear();
  }

  push(bytes: Uint8Array): void {
    const joined = new Uint8Array(this.buf.length + bytes.length);
    joined.set(this.buf);
    joined.set(bytes, this.buf.length);
    this.buf = joined;
    for (;;) {
      if (this.buf.length === 0) return;
      const pr = probeLinkFrame(this.buf);
      if (pr.kind === 'need-more') return;
      if (pr.kind === 'garbage') {
        this.stats.bad++;
        this.buf = this.buf.subarray(1);
        continue;
      }
      const frame = this.buf.subarray(0, pr.length);
      this.buf = this.buf.subarray(pr.length);
      this.stats.frames++;
      if (!pr.crcOk) {
        this.stats.bad++;
        continue;
      }
      this.frame(parseLinkFrame(frame));
    }
  }

  private frame(p: LinkParse): void {
    const c = p.control;
    if (!c || c.dir) return; // our own transmission, or another master
    if (!c.prm) {
      this.onLink?.(p);
      return;
    }
    if (c.fn !== 3 && c.fn !== 4) return; // user data only
    const seg = parseSegment(p.userData);
    if (!seg) return;
    let part = this.partial.get(p.src);
    if (seg.fir) {
      part = { next: (seg.seq + 1) & 0x3f, bytes: [...seg.payload], segments: 1 };
    } else if (part && seg.seq === part.next) {
      part.bytes.push(...seg.payload);
      part.next = (seg.seq + 1) & 0x3f;
      part.segments++;
    } else {
      this.partial.delete(p.src);
      this.stats.brokenFragments++;
      return;
    }
    if (!seg.fin) {
      this.partial.set(p.src, part);
      return;
    }
    this.partial.delete(p.src);
    const bytes = Uint8Array.from(part.bytes);
    const app = parseFragment(bytes);
    if (!app) {
      this.stats.bad++;
      return;
    }
    this.onFragment({ src: p.src, dest: p.dest, bytes, app, segments: part.segments });
  }
}
