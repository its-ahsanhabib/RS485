import {
  isResponseFunction,
  objectHeader,
  packAppControl,
  parseFragment,
  parseSegment,
  segmentFragment,
  type ObjectBlock,
} from '../protocols/dnp3/application';
import { buildLinkFrame, parseLinkFrame, type LinkControl } from '../protocols/dnp3/link';

/** Which event class (1–3) a kind of point reports its changes in, or 0 for no events. */
export type EventClass = 0 | 1 | 2 | 3;
export type OutstationKind = 'binary' | 'analog' | 'counter';

export interface OutstationOptions {
  /** Link address this outstation answers to. Default 10. */
  address?: number;
  /** Points per kind (0–100). Defaults: 8 binary, 8 analog, 4 counters (4/3/2 in demo mode). */
  binaryCount?: number;
  analogCount?: number;
  counterCount?: number;
  /** Event class of each kind. Defaults: binary 1, analog 2, counters 3. */
  classes?: Partial<Record<OutstationKind, EventClass>>;
  /** Largest change of an analog point that is not reported as an event. Default 0 (every change). */
  analogDeadband?: number;
  /** Events kept per outstation before it reports an overflow (1–100). Default 100. */
  maxEvents?: number;
  /** The Demo port's behaviour: fixed sample values that move a little with every READ. */
  demo?: boolean;
  now?: () => number;
}

export interface OutstationStats {
  requests: number;
  responses: number;
  /** Requests answered with an error in the IIN (unsupported function or object). */
  errors: number;
  eventsGenerated: number;
  eventsConfirmed: number;
  eventsDropped: number;
  confirms: number;
}

interface PointEvent {
  seq: number;
  kind: OutstationKind;
  index: number;
  value: number | boolean;
  flags: number;
  time: number;
  cls: 1 | 2 | 3;
}

export const MAX_POINTS = 100;
const ONLINE = 0x01;
const OVER_RANGE = 0x20;
const KIND_GROUPS: Record<OutstationKind, { static: number; event: number }> = {
  binary: { static: 1, event: 2 },
  analog: { static: 30, event: 32 },
  counter: { static: 20, event: 22 },
};
const clampCount = (n: number | undefined, d: number) =>
  Math.max(0, Math.min(MAX_POINTS, Math.floor(Number.isFinite(n) ? n! : d)));

const le = (v: number, bytes: number): number[] => {
  const out: number[] = [];
  let x = v < 0 ? v + 2 ** (8 * bytes) : v;
  for (let i = 0; i < bytes; i++) {
    out.push(x % 256);
    x = Math.floor(x / 256);
  }
  return out;
};

/**
 * A DNP3 outstation: a point database (binary inputs, analog inputs, counters) answering a master's
 * class 0/1/2/3 and group reads, buffering events when points change, keeping them until the master
 * CONFIRMs, and reporting the restart, class-event and overflow bits in the IIN. Used for the
 * Outstation page, the Demo port and tests. Not implemented: unsolicited responses (they are accepted
 * and ignored), control outputs, time synchronisation, multi-fragment requests.
 */
export class Dnp3Outstation {
  address: number;
  readonly binary: boolean[];
  readonly analog: number[];
  readonly counters: number[];
  readonly classes: Record<OutstationKind, EventClass>;
  analogDeadband: number;
  readonly stats: OutstationStats = {
    requests: 0,
    responses: 0,
    errors: 0,
    eventsGenerated: 0,
    eventsConfirmed: 0,
    eventsDropped: 0,
    confirms: 0,
  };
  /** "Device restart" in the IIN, set at power-up and cleared by the master. */
  restart = true;
  private overflow = false;
  private events: PointEvent[] = [];
  private nextEventSeq = 1;
  /** Events included in the last response that asked for a CONFIRM, by application sequence number. */
  private awaiting: { seq: number; ids: Set<number> } | null = null;
  private reads = 0;
  private moves = 0;
  private lastMove: number | null = null;
  private maxEvents: number;
  private demo: boolean;
  private now: () => number;
  private lastFragment: number | null = null;

  constructor(opts: OutstationOptions = {}) {
    this.address = opts.address ?? 10;
    this.demo = opts.demo === true;
    this.now = opts.now ?? (() => Date.now());
    this.maxEvents = Math.max(1, Math.min(MAX_POINTS, Math.floor(opts.maxEvents ?? 100)));
    this.analogDeadband = Math.max(0, opts.analogDeadband ?? 0);
    this.classes = { binary: 1, analog: 2, counter: 3, ...opts.classes };
    if (this.demo) {
      this.binary = [true, false, true, true];
      this.analog = [2300, -5, 32767];
      this.counters = [1000, 2];
    } else {
      this.binary = new Array<boolean>(clampCount(opts.binaryCount, 8)).fill(false);
      this.analog = new Array<number>(clampCount(opts.analogCount, 8)).fill(0);
      this.counters = new Array<number>(clampCount(opts.counterCount, 4)).fill(0);
    }
  }

  // ---- the point database ------------------------------------------------------------------------

  setBinary(i: number, v: boolean): void {
    if (i < 0 || i >= this.binary.length || this.binary[i] === v) return;
    this.binary[i] = v;
    this.record('binary', i, v, ONLINE | (v ? 0x80 : 0));
  }

  setAnalog(i: number, v: number): void {
    if (i < 0 || i >= this.analog.length || !Number.isFinite(v)) return;
    const value = Math.round(v);
    const old = this.analog[i]!;
    if (value === old) return;
    this.analog[i] = value;
    if (Math.abs(value - old) > this.analogDeadband) this.record('analog', i, value, ONLINE);
  }

  setCounter(i: number, v: number): void {
    if (i < 0 || i >= this.counters.length || !Number.isFinite(v)) return;
    const value = Math.max(0, Math.min(0xffffffff, Math.round(v)));
    if (this.counters[i] === value) return;
    this.counters[i] = value;
    this.record('counter', i, value, ONLINE);
  }

  /** Events kept before an overflow is reported (1–100). */
  setMaxEvents(n: number): void {
    this.maxEvents = Math.max(1, Math.min(MAX_POINTS, Math.floor(Number.isFinite(n) ? n : 100)));
  }

  /** Resize a table (keeping what fits). */
  resize(kind: OutstationKind, n: number): void {
    const arr = kind === 'binary' ? this.binary : kind === 'analog' ? this.analog : this.counters;
    const size = clampCount(n, arr.length);
    const fill = kind === 'binary' ? false : 0;
    while (arr.length < size) (arr as Array<boolean | number>).push(fill);
    arr.length = size;
    this.events = this.events.filter((e) => e.kind !== kind || e.index < size);
  }

  /** Events waiting for the master, per class. */
  pendingEvents(): Record<1 | 2 | 3, number> {
    const out = { 1: 0, 2: 0, 3: 0 };
    for (const e of this.events) out[e.cls]++;
    return out;
  }

  clearEvents(): void {
    this.events = [];
    this.awaiting = null;
    this.overflow = false;
  }

  private record(
    kind: OutstationKind,
    index: number,
    value: number | boolean,
    flags: number,
  ): void {
    const cls = this.classes[kind];
    if (cls === 0) return;
    if (this.events.length >= this.maxEvents) {
      this.overflow = true;
      this.stats.eventsDropped++;
      return;
    }
    this.stats.eventsGenerated++;
    this.events.push({
      seq: this.nextEventSeq++,
      kind,
      index,
      value,
      flags,
      time: this.now(),
      cls,
    });
  }

  // ---- the wire ----------------------------------------------------------------------------------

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

  private iin(iin2: number): [number, number] {
    const p = this.pendingEvents();
    const iin1 =
      (p[1] ? 0x02 : 0) | (p[2] ? 0x04 : 0) | (p[3] ? 0x08 : 0) | (this.restart ? 0x80 : 0);
    return [iin1, iin2 | (this.overflow ? 0x08 : 0)];
  }

  private application(userData: Uint8Array, master: number, broadcast: boolean): Uint8Array | null {
    const seg = parseSegment(userData);
    if (!seg || !(seg.fir && seg.fin)) return null; // requests are one segment
    const frag = parseFragment(seg.payload);
    if (!frag || isResponseFunction(frag.fn)) return null;
    this.stats.requests++;
    if (frag.fn === 0) {
      this.confirm(frag.control.seq);
      return null;
    }
    let iin2 = 0;
    const objects: number[] = [];
    let con = false;
    const ids = new Set<number>();
    switch (frag.fn) {
      case 1: // READ
        for (const b of frag.objects.blocks) iin2 |= this.read(b, objects, ids);
        if (frag.objects.problem) iin2 |= 0x04;
        if (ids.size) con = true;
        this.afterRead();
        break;
      case 2: // WRITE: only "clear the restart bit" (g80 v1, index 7 = 0)
        for (const b of frag.objects.blocks) {
          if (b.group === 80 && b.variation === 1) {
            const bit = b.points.find((p) => p.index === 7);
            if (bit && bit.value === 'OFF') this.restart = false;
          } else iin2 |= 0x02;
        }
        break;
      case 13: // cold restart
      case 14: // warm restart
        this.restart = true;
        objects.push(...objectHeader(52, 2, 0x07, [1]), 100, 0); // back in 100 ms
        break;
      case 20:
      case 21:
        break; // unsolicited enable/disable: accepted, nothing is ever sent unsolicited
      case 23:
        objects.push(...objectHeader(52, 2, 0x07, [1]), 0, 0); // delay measurement: 0 ms
        break;
      default:
        iin2 |= 0x01;
    }
    if (iin2 & 0x07) this.stats.errors++;
    if (broadcast) return null; // broadcasts are never answered
    return this.respond(frag.control.seq, seg.seq, master, objects, iin2, con ? ids : null);
  }

  private respond(
    appSeq: number,
    tseq0: number,
    master: number,
    objects: number[],
    iin2: number,
    confirmIds: Set<number> | null,
  ): Uint8Array {
    const [i1, i2] = this.iin(iin2);
    const app = Uint8Array.from([
      packAppControl({ fir: true, fin: true, con: confirmIds !== null, uns: false, seq: appSeq }),
      129,
      i1,
      i2,
      ...objects,
    ]);
    if (confirmIds) this.awaiting = { seq: appSeq, ids: confirmIds };
    const control: LinkControl = { dir: false, prm: true, fcb: false, fcvDfc: false, fn: 4 };
    this.lastFragment = appSeq;
    this.stats.responses++;
    let tseq = tseq0;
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

  /** The master confirmed the events of the response with this sequence number. */
  private confirm(seq: number): void {
    this.stats.confirms++;
    const a = this.awaiting;
    if (!a || a.seq !== seq) return;
    const before = this.events.length;
    this.events = this.events.filter((e) => !a.ids.has(e.seq));
    this.stats.eventsConfirmed += before - this.events.length;
    this.awaiting = null;
    if (this.events.length < this.maxEvents) this.overflow = false;
  }

  /** Demo port: the values move a little, at most once a second, when the master reads. */
  private afterRead(): void {
    this.reads++;
    if (!this.demo) return;
    const t = this.now();
    if (this.lastMove !== null && t - this.lastMove < 1000) return;
    this.lastMove = t;
    this.moves++;
    this.setAnalog(0, 2300 + (this.moves % 10));
    this.setCounter(0, 1000 + this.moves);
    if (this.moves % 4 === 0) this.setBinary(3, !this.binary[3]);
  }

  // ---- READ ---------------------------------------------------------------------------------------

  /** Append the answer to one object header of a READ. Returns IIN2 bits for what it could not do. */
  private read(b: ObjectBlock, out: number[], ids: Set<number>): number {
    if (b.group === 60) {
      if (b.variation === 1) {
        this.staticAll(out);
        return 0;
      }
      if (b.variation >= 2 && b.variation <= 4) {
        this.eventsOf(out, ids, (e) => e.cls === b.variation - 1);
        return 0;
      }
      return 0x02;
    }
    for (const kind of ['binary', 'analog', 'counter'] as OutstationKind[]) {
      const g = KIND_GROUPS[kind];
      if (b.group === g.static) return this.staticRange(kind, b, out);
      if (b.group === g.event) {
        this.eventsOf(out, ids, (e) => e.kind === kind);
        return 0;
      }
    }
    return 0x02; // object unknown
  }

  private staticAll(out: number[]): void {
    for (const kind of ['binary', 'analog', 'counter'] as OutstationKind[]) {
      const n = this.table(kind).length;
      if (n) this.writeStatic(kind, 0, 0, n - 1, out);
    }
  }

  private table(kind: OutstationKind): ArrayLike<boolean | number> {
    return kind === 'binary' ? this.binary : kind === 'analog' ? this.analog : this.counters;
  }

  private staticRange(kind: OutstationKind, b: ObjectBlock, out: number[]): number {
    const n = this.table(kind).length;
    let first = 0;
    let last = n - 1;
    const q = b.qualifier & 0x0f;
    if (q === 0 || q === 1) {
      const m = /^(\d+)\.\.(\d+)$/.exec(b.range);
      if (!m) return 0x04;
      first = Number(m[1]);
      last = Number(m[2]);
      if (first > last || last >= n) return 0x04; // parameter error: outside the database
    } else if (q === 7 || q === 8) {
      const m = /^count (\d+)$/.exec(b.range);
      if (!m) return 0x04;
      last = Math.min(n, Number(m[1])) - 1;
    } else if (q !== 6) return 0x04;
    if (n === 0 || last < first) return 0;
    const v = b.variation;
    const allowed =
      kind === 'binary' ? [0, 1, 2] : kind === 'analog' ? [0, 1, 2, 3, 4] : [0, 1, 2, 5, 6];
    if (!allowed.includes(v)) return 0x02;
    this.writeStatic(kind, v, first, last, out);
    return 0;
  }

  private writeStatic(
    kind: OutstationKind,
    variation: number,
    first: number,
    last: number,
    out: number[],
  ): void {
    const g = KIND_GROUPS[kind].static;
    const v = variation === 0 ? (kind === 'binary' ? 2 : 1) : variation;
    out.push(
      ...objectHeader(
        g,
        v,
        first > 255 || last > 255 ? 0x01 : 0x00,
        first > 255 || last > 255 ? [...le(first, 2), ...le(last, 2)] : [first, last],
      ),
    );
    if (kind === 'binary') {
      if (v === 1) {
        const bytes = new Array<number>(Math.ceil((last - first + 1) / 8)).fill(0);
        for (let i = first; i <= last; i++)
          if (this.binary[i]) bytes[(i - first) >> 3]! |= 1 << ((i - first) & 7);
        out.push(...bytes);
      } else for (let i = first; i <= last; i++) out.push(ONLINE | (this.binary[i] ? 0x80 : 0));
      return;
    }
    for (let i = first; i <= last; i++) {
      const raw = kind === 'analog' ? this.analog[i]! : this.counters[i]!;
      const bits = v === 1 || v === 3 || v === 5 ? 32 : 16;
      const lo = kind === 'analog' ? -(2 ** (bits - 1)) : 0;
      const hi = kind === 'analog' ? 2 ** (bits - 1) - 1 : 2 ** bits - 1;
      const value = Math.max(lo, Math.min(hi, raw));
      const flags = ONLINE | (value !== raw ? OVER_RANGE : 0);
      const flagged = v === 1 || v === 2;
      out.push(...(flagged ? [flags] : []), ...le(value, bits / 8));
    }
  }

  private eventsOf(out: number[], ids: Set<number>, pick: (e: PointEvent) => boolean): void {
    const list = this.events.filter(pick);
    let i = 0;
    while (i < list.length) {
      const kind = list[i]!.kind;
      let j = i;
      while (j < list.length && list[j]!.kind === kind) j++;
      const run = list.slice(i, j);
      const g = KIND_GROUPS[kind].event;
      const v = kind === 'binary' ? 2 : 3;
      out.push(...objectHeader(g, kind === 'counter' ? 5 : v, 0x28, le(run.length, 2)));
      for (const e of run) {
        ids.add(e.seq);
        out.push(...le(e.index, 2), e.flags);
        if (kind === 'analog') out.push(...le(e.value as number, 4));
        else if (kind === 'counter') out.push(...le(e.value as number, 4));
        out.push(...le(e.time, 6));
      }
      i = j;
    }
  }

  /** The last application sequence number answered (for tests). */
  get lastSeq(): number | null {
    return this.lastFragment;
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
