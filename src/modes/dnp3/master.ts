import { dnp3 } from '../../protocols/dnp3';
import { pointKindOfGroup, type PointKind } from '../../protocols/dnp3/application';
import { RingBuffer } from '../../util/ring';
import type { Dnp3ExchangeOptions, Dnp3Result } from './exchange';

export interface MasterConfig {
  /** Outstation link address and our own. */
  outstation: number;
  master: number;
  /** Time between integrity (class 1, 2, 3 + 0) polls. 0 = one at the start only. */
  integrityMs: number;
  /** Time between event polls of the classes below. 0 = none (events then come with the integrity poll). */
  eventMs: number;
  classes: { 1: boolean; 2: boolean; 3: boolean };
  timeoutMs: number;
  retries: number;
  /** Write "restart cleared" when the outstation reports a restart, then do an integrity poll. */
  clearRestart: boolean;
  /** Poll for events at once when the IIN says a class has some, without waiting for the interval. */
  eventOnIin: boolean;
}

export const defaultMasterConfig = (): MasterConfig => ({
  outstation: 10,
  master: 1,
  integrityMs: 10_000,
  eventMs: 1000,
  classes: { 1: true, 2: true, 3: true },
  timeoutMs: 1000,
  retries: 1,
  clearRestart: true,
  eventOnIin: true,
});

export function validateMasterConfig(c: Partial<MasterConfig>): Record<string, string> {
  const errs: Record<string, string> = {};
  const intIn = (k: keyof MasterConfig, lo: number, hi: number, label: string) => {
    const v = c[k] as number | undefined;
    if (!Number.isInteger(v) || v! < lo || v! > hi) errs[k] = `${label} must be ${lo}–${hi}`;
  };
  intIn('outstation', 0, 65519, 'Outstation address');
  intIn('master', 0, 65519, 'Master address');
  intIn('integrityMs', 0, 3_600_000, 'Integrity interval');
  intIn('eventMs', 0, 3_600_000, 'Event interval');
  intIn('timeoutMs', 50, 60_000, 'Timeout');
  intIn('retries', 0, 10, 'Retries');
  if (c.outstation !== undefined && c.outstation === c.master)
    errs.master = 'The master and the outstation need different addresses';
  return errs;
}

export interface PointState {
  kind: PointKind;
  index: number;
  value: number | boolean;
  flags: number | null;
  /** When it was last reported. */
  updatedAt: number;
  /** When its value last differed from the one before (null until it has changed once). */
  changedAt: number | null;
}

export interface EventRecord {
  /** When the event arrived. */
  t: number;
  kind: PointKind;
  index: number;
  value: number | boolean;
  flags: number | null;
}

export interface MasterStats {
  requests: number;
  ok: number;
  timeouts: number;
  /** Answers whose IIN reported an error (unsupported function, unknown object, parameter error). */
  iinErrors: number;
  integrityPolls: number;
  eventPolls: number;
  eventsReceived: number;
  confirmsSent: number;
  restartsSeen: number;
  lastRoundTripMs: number | null;
  avgRoundTripMs: number | null;
  /** IIN of the latest answer, as names. */
  iin: string[];
}

export const newMasterStats = (): MasterStats => ({
  requests: 0,
  ok: 0,
  timeouts: 0,
  iinErrors: 0,
  integrityPolls: 0,
  eventPolls: 0,
  eventsReceived: 0,
  confirmsSent: 0,
  restartsSeen: 0,
  lastRoundTripMs: null,
  avgRoundTripMs: null,
  iin: [],
});

export interface MasterDeps {
  exchange(
    frame: Uint8Array,
    o: Pick<Dnp3ExchangeOptions, 'outstation' | 'master' | 'timeoutMs' | 'retries' | 'signal'>,
  ): Promise<Dnp3Result>;
  now(): number;
  /** Resolves after `ms`; must resolve (not reject) when `signal` aborts. */
  sleep(ms: number, signal: AbortSignal): Promise<void>;
}

export interface MasterHandlers {
  /** The point table or event log changed. */
  onChange?(): void;
  /** Polling cannot continue (not connected…). */
  onFatal?(message: string): void;
  /** Nothing is scheduled any more (integrity interval 0 and no event polling). */
  onFinished?(): void;
}

/** Shortest time between event polls that were triggered by the IIN. */
export const MIN_EVENT_GAP_MS = 100;

const CLASS_HEADER = (n: 1 | 2 | 3) => [0x3c, n + 1, 0x06];

/** A DNP3 master: integrity and event polls on a schedule, keeping the points it has heard about. */
export class Dnp3Master {
  readonly points = new Map<string, PointState>();
  readonly events = new RingBuffer<EventRecord>(500);
  readonly stats: MasterStats = newMasterStats();
  private abort = new AbortController();
  private loop: Promise<void> | null = null;
  private seq = 0;
  private rttSum = 0;
  private rttN = 0;
  private needIntegrity = true;
  private eventSoon = false;
  private lastEventPoll = -Infinity;

  constructor(
    private cfg: MasterConfig,
    private deps: MasterDeps,
    private handlers: MasterHandlers = {},
  ) {
    const problems = validateMasterConfig(cfg);
    if (Object.keys(problems).length) throw new Error(Object.values(problems).join('; '));
  }

  get running(): boolean {
    return this.loop !== null;
  }

  start(): void {
    if (this.loop) return;
    this.abort = new AbortController();
    this.loop = this.run().finally(() => {
      this.loop = null;
    });
  }

  async stop(): Promise<void> {
    this.abort.abort();
    await this.loop;
  }

  /** Ask for an integrity poll as soon as the loop is free. */
  requestIntegrity(): void {
    this.needIntegrity = true;
  }

  /** Points of one kind, in index order. */
  pointsOf(kind: PointKind): PointState[] {
    return [...this.points.values()]
      .filter((p) => p.kind === kind)
      .sort((a, b) => a.index - b.index);
  }

  private async run(): Promise<void> {
    const { signal } = this.abort;
    const { integrityMs, eventMs } = this.cfg;
    const classes = ([1, 2, 3] as const).filter((n) => this.cfg.classes[n]);
    let nextInt = this.deps.now();
    let nextEvt = eventMs > 0 && classes.length ? this.deps.now() + eventMs : Infinity;
    while (!signal.aborted) {
      const t = this.deps.now();
      let fatal: string | null = null;
      if (this.needIntegrity || t >= nextInt) {
        this.needIntegrity = false;
        fatal = await this.poll('integrity', signal);
        nextInt = integrityMs > 0 ? this.deps.now() + integrityMs : Infinity;
      } else if ((this.eventSoon && t - this.lastEventPoll >= MIN_EVENT_GAP_MS) || t >= nextEvt) {
        this.eventSoon = false;
        this.lastEventPoll = t;
        fatal = await this.poll('events', signal);
        nextEvt = eventMs > 0 && classes.length ? this.deps.now() + eventMs : Infinity;
      } else {
        // an IIN-triggered event poll waits out the minimum gap, so a chatty outstation can't flood the bus
        const soon = this.eventSoon ? this.lastEventPoll + MIN_EVENT_GAP_MS : Infinity;
        const wait = Math.min(nextInt, nextEvt, soon) - t;
        if (!Number.isFinite(wait)) break; // nothing scheduled any more
        await this.deps.sleep(Math.max(0, wait), signal);
        continue;
      }
      if (fatal) {
        this.handlers.onFatal?.(fatal);
        return;
      }
      if (signal.aborted) return;
      if (!this.needIntegrity && !this.eventSoon && !Number.isFinite(Math.min(nextInt, nextEvt)))
        break;
    }
    if (!signal.aborted) this.handlers.onFinished?.();
  }

  private nextSeq(): number {
    const s = this.seq;
    this.seq = (this.seq + 1) & 0x0f;
    return s;
  }

  private request(fields: Record<string, unknown>): Uint8Array {
    return dnp3.build({
      dest: this.cfg.outstation,
      src: this.cfg.master,
      seq: this.nextSeq(),
      ...fields,
    });
  }

  /** One poll; returns a message if polling cannot continue. */
  private async poll(kind: 'integrity' | 'events', signal: AbortSignal): Promise<string | null> {
    const classes = ([1, 2, 3] as const).filter((n) => this.cfg.classes[n]);
    const frame =
      kind === 'integrity'
        ? this.request({ message: 0 })
        : this.request({
            message: 18,
            function: 1,
            objects: classes
              .flatMap(CLASS_HEADER)
              .map((b) => b.toString(16).padStart(2, '0'))
              .join(' '),
          });
    const res = await this.exchange(frame, signal);
    if (res === 'aborted') return null;
    if (res === 'error') return 'Could not send (is a port connected?)';
    if (kind === 'integrity') this.stats.integrityPolls++;
    else this.stats.eventPolls++;
    if (!res) return null;
    // the outstation says what it needs next
    const iin1 = res.iin?.[0] ?? 0;
    if (iin1 & 0x80) {
      this.stats.restartsSeen++;
      if (this.cfg.clearRestart) {
        const w = await this.exchange(
          this.request({ message: 18, function: 2, objects: '50 01 00 07 07 00' }),
          signal,
        );
        if (w === 'aborted') return null;
        this.needIntegrity = true; // data may have been lost across the restart
      }
    }
    if (this.cfg.eventOnIin && iin1 & 0x0e) {
      const wanted = ([1, 2, 3] as const).some((n) => this.cfg.classes[n] && iin1 & (1 << n));
      if (wanted) this.eventSoon = true;
    }
    return null;
  }

  /** Send and apply the answer. `null`: no answer; `'aborted'` / `'error'`: stop; otherwise the result. */
  private async exchange(
    frame: Uint8Array,
    signal: AbortSignal,
  ): Promise<Dnp3Result | null | 'aborted' | 'error'> {
    this.stats.requests++;
    const res = await this.deps.exchange(frame, {
      outstation: this.cfg.outstation,
      master: this.cfg.master,
      timeoutMs: this.cfg.timeoutMs,
      retries: this.cfg.retries,
      signal,
    });
    if (res.status === 'aborted') return 'aborted';
    if (res.status === 'error') return 'error';
    if (res.status === 'timeout') {
      this.stats.timeouts++;
      this.handlers.onChange?.();
      return null;
    }
    this.stats.ok++;
    this.stats.confirmsSent += res.confirms;
    this.stats.iin = res.iinNames;
    if (res.iin && res.iin[1] & 0x07) this.stats.iinErrors++;
    if (res.elapsedMs !== null) {
      this.rttSum += res.elapsedMs;
      this.rttN++;
      this.stats.lastRoundTripMs = res.elapsedMs;
      this.stats.avgRoundTripMs = this.rttSum / this.rttN;
    }
    this.apply(res);
    this.handlers.onChange?.();
    return res;
  }

  private apply(res: Dnp3Result): void {
    const t = this.deps.now();
    for (const f of res.fragments)
      for (const block of f.app.objects.blocks) {
        const k = pointKindOfGroup(block.group);
        if (!k) continue;
        for (const p of block.points) {
          if (p.index === null || p.value === null) continue;
          const value: number | boolean = typeof p.value === 'string' ? p.value === 'ON' : p.value;
          const key = `${k.kind}:${p.index}`;
          const old = this.points.get(key);
          const changed = old !== undefined && old.value !== value;
          this.points.set(key, {
            kind: k.kind,
            index: p.index,
            value,
            flags: p.flags ?? null,
            updatedAt: t,
            changedAt: changed ? t : (old?.changedAt ?? null),
          });
          if (k.event) {
            this.stats.eventsReceived++;
            this.events.push({ t, kind: k.kind, index: p.index, value, flags: p.flags ?? null });
          }
        }
      }
  }
}
