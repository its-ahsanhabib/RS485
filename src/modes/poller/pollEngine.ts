import { modbusRtu } from '../../protocols/modbusRtu';
import type { AttemptOutcome, ExchangeResult } from '../../protocols/exchange';
import type { ProtocolPlugin } from '../../protocols/types';
import { TABLE_FOR_READ_FC, type RegisterTableName } from '../../decode/registerMap';
import type { PollJob } from '../../store/types';

// ---- job validation and defaults ---------------------------------------------------------------

export const DEFAULT_MAX_REGISTERS = 125;
export const DEFAULT_MAX_COILS = 2000;

/** Largest request the Modbus spec allows for this function code. */
export const maxPerRequestLimit = (fc: number): number =>
  fc <= 2 ? DEFAULT_MAX_COILS : DEFAULT_MAX_REGISTERS;

export const defaultJob = (): PollJob => ({
  id: '',
  name: 'New poll job',
  slave: 1,
  fc: 3,
  start: 0,
  count: 10,
  maxPerRequest: DEFAULT_MAX_REGISTERS,
  intervalMs: 1000,
  timeoutMs: 500,
  retries: 1,
  registerMapId: null,
});

/** Settings with defaults filled in, so the rest of the code never handles `undefined`. */
export interface ResolvedJob {
  slave: number;
  fc: 1 | 2 | 3 | 4;
  start: number;
  count: number;
  maxPerRequest: number;
  intervalMs: number;
  timeoutMs: number;
  retries: number;
  table: RegisterTableName;
}

export function resolveJob(job: PollJob): ResolvedJob {
  return {
    slave: job.slave,
    fc: job.fc,
    start: job.start,
    count: job.count,
    maxPerRequest: job.maxPerRequest ?? maxPerRequestLimit(job.fc),
    intervalMs: job.intervalMs ?? 1000,
    timeoutMs: job.timeoutMs ?? 500,
    retries: job.retries ?? 1,
    table: TABLE_FOR_READ_FC[job.fc]!,
  };
}

/** Field → message. Empty object means the job can run. */
export function validatePollJob(job: Partial<PollJob>): Record<string, string> {
  const e: Record<string, string> = {};
  const int = (v: unknown, lo: number, hi: number) =>
    typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
  if (!int(job.slave, 1, 255)) e.slave = 'Slave address must be 1–255';
  if (![1, 2, 3, 4].includes(job.fc as number)) e.fc = 'Choose function 01–04';
  if (!int(job.start, 0, 65535)) e.start = 'Start must be 0–65535';
  if (!int(job.count, 1, 65536)) e.count = 'Count must be 1–65536';
  else if (int(job.start, 0, 65535) && (job.start as number) + (job.count as number) > 65536) {
    e.count = 'Range runs past address 65535';
  }
  const limit = maxPerRequestLimit(job.fc ?? 3);
  if (job.maxPerRequest !== undefined && !int(job.maxPerRequest, 1, limit)) {
    e.maxPerRequest = `Per request must be 1–${limit}`;
  }
  if (job.intervalMs !== undefined && !int(job.intervalMs, 0, 3_600_000))
    e.intervalMs = 'Interval must be 0–3,600,000 ms';
  if (job.timeoutMs !== undefined && !int(job.timeoutMs, 10, 60_000))
    e.timeoutMs = 'Timeout must be 10–60,000 ms';
  if (job.retries !== undefined && !int(job.retries, 0, 10)) e.retries = 'Retries must be 0–10';
  return e;
}

export interface Chunk {
  start: number;
  count: number;
  /** Index of `start` within the whole polled range. */
  offset: number;
}

/** Split `count` items starting at `start` into sequential requests of at most `max`. */
export function planChunks(start: number, count: number, max: number): Chunk[] {
  const out: Chunk[] = [];
  const size = Math.max(1, Math.floor(max));
  for (let off = 0; off < count; off += size) {
    out.push({ start: start + off, count: Math.min(size, count - off), offset: off });
  }
  return out;
}

// ---- results store -----------------------------------------------------------------------------

/** Latest values for the polled range, in plain typed arrays (no per-register objects). */
export class PollStore {
  /** Register value, or 0/1 for coils and discrete inputs. */
  readonly values: Uint16Array;
  /** 1 once the register has been read successfully. */
  readonly valid: Uint8Array;
  /** `now()` of the last successful read; 0 = never. */
  readonly updatedAt: Float64Array;
  /** `now()` when the value last *changed*; 0 = never changed (first read is not a change). */
  readonly changedAt: Float64Array;
  readonly errors: (string | null)[];

  constructor(
    readonly start: number,
    readonly count: number,
  ) {
    this.values = new Uint16Array(count);
    this.valid = new Uint8Array(count);
    this.updatedAt = new Float64Array(count);
    this.changedAt = new Float64Array(count);
    this.errors = new Array<string | null>(count).fill(null);
  }

  /** Store a chunk; returns how many values changed. */
  apply(offset: number, data: ArrayLike<number>, t: number): number {
    let changed = 0;
    for (let i = 0; i < data.length && offset + i < this.count; i++) {
      const k = offset + i;
      const v = data[i]! & 0xffff;
      if (this.valid[k] && this.values[k] !== v) {
        this.changedAt[k] = t;
        changed++;
      }
      this.values[k] = v;
      this.valid[k] = 1;
      this.updatedAt[k] = t;
      this.errors[k] = null;
    }
    return changed;
  }

  /** Mark a chunk as failed. Old values stay visible, flagged with the error. */
  fail(offset: number, count: number, message: string): void {
    for (let k = offset; k < offset + count && k < this.count; k++) this.errors[k] = message;
  }
}

// ---- statistics --------------------------------------------------------------------------------

export interface PollStats {
  /** Frames put on the wire (every attempt, including retries). */
  requests: number;
  /** Valid answers (data or exception). */
  responses: number;
  exceptions: number;
  timeouts: number;
  crcErrors: number;
  /** Responses from the wrong slave/function, or failed writes. */
  other: number;
  /** Cycles (full passes over the range) completed. */
  cycles: number;
  avgResponseMs: number | null;
  minResponseMs: number | null;
  maxResponseMs: number | null;
  lastCycleMs: number | null;
  /** Internal: sum of response times behind `avgResponseMs`. */
  totalResponseMs: number;
}

export const newStats = (): PollStats => ({
  requests: 0,
  responses: 0,
  exceptions: 0,
  timeouts: 0,
  crcErrors: 0,
  other: 0,
  cycles: 0,
  avgResponseMs: null,
  minResponseMs: null,
  maxResponseMs: null,
  lastCycleMs: null,
  totalResponseMs: 0,
});

export function recordOutcome(s: PollStats, o: AttemptOutcome): void {
  if (o.outcome === 'aborted' || o.outcome === 'error') return; // nothing (complete) went on the wire
  s.requests++;
  switch (o.outcome) {
    case 'ok':
    case 'exception':
      s.responses++;
      if (o.outcome === 'exception') s.exceptions++;
      if (o.elapsedMs !== null) {
        s.totalResponseMs += o.elapsedMs;
        s.avgResponseMs = s.totalResponseMs / s.responses;
        s.minResponseMs =
          s.minResponseMs === null ? o.elapsedMs : Math.min(s.minResponseMs, o.elapsedMs);
        s.maxResponseMs =
          s.maxResponseMs === null ? o.elapsedMs : Math.max(s.maxResponseMs, o.elapsedMs);
      }
      break;
    case 'timeout':
      s.timeouts++;
      break;
    case 'crc':
      s.crcErrors++;
      break;
    default:
      s.other++;
  }
}

// ---- the poller --------------------------------------------------------------------------------

export interface RequestOptions {
  timeoutMs: number;
  retries: number;
  signal: AbortSignal;
  onOutcome: (o: AttemptOutcome) => void;
}

export interface PollerDeps {
  /** Run one request through the shared queue and wait for the answer. */
  request(frame: Uint8Array, opts: RequestOptions): Promise<ExchangeResult>;
  now(): number;
  /** How requests are framed: Modbus RTU (default) or Modbus TCP. `request` must use the same one. */
  protocol?: ProtocolPlugin;
  /** Resolves after `ms`; must resolve (not reject) when `signal` aborts. */
  sleep(ms: number, signal: AbortSignal): Promise<void>;
}

export interface PollerHandlers {
  onChunk?(chunk: Chunk, result: ExchangeResult, changed: number): void;
  /** After every full pass; `startedAt` is `now()` when the pass began. */
  onCycle?(cycle: number, startedAt: number, durationMs: number): void;
  /** The poller stopped by itself (e.g. the port disconnected). */
  onFatal?(message: string): void;
}

export class Poller {
  readonly store: PollStore;
  readonly stats: PollStats = newStats();
  readonly chunks: Chunk[];
  private job: ResolvedJob;
  private abort = new AbortController();
  /** Modbus TCP transaction id; ignored by RTU. */
  private transaction = 0;
  private loop: Promise<void> | null = null;

  constructor(
    job: PollJob,
    private deps: PollerDeps,
    private handlers: PollerHandlers = {},
  ) {
    const problems = validatePollJob(job);
    if (Object.keys(problems).length) throw new Error(Object.values(problems).join('; '));
    this.job = resolveJob(job);
    this.store = new PollStore(this.job.start, this.job.count);
    this.chunks = planChunks(this.job.start, this.job.count, this.job.maxPerRequest);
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

  /** Stop after aborting any request in flight. Resolves when the loop has ended. */
  async stop(): Promise<void> {
    this.abort.abort();
    await this.loop;
  }

  private async run(): Promise<void> {
    const { signal } = this.abort;
    while (!signal.aborted) {
      const t0 = this.deps.now();
      for (const chunk of this.chunks) {
        if (signal.aborted) return;
        const fatal = await this.pollChunk(chunk, signal);
        if (fatal) {
          this.handlers.onFatal?.(fatal);
          return;
        }
      }
      if (signal.aborted) return;
      const duration = this.deps.now() - t0;
      this.stats.cycles++;
      this.stats.lastCycleMs = duration;
      this.handlers.onCycle?.(this.stats.cycles, t0, duration);
      // Interval is measured start to start; a slow cycle simply starts the next one right away.
      await this.deps.sleep(Math.max(0, this.job.intervalMs - duration), signal);
    }
  }

  /** Returns a message if polling cannot continue. */
  private async pollChunk(chunk: Chunk, signal: AbortSignal): Promise<string | null> {
    let frame: Uint8Array;
    try {
      this.transaction = (this.transaction + 1) & 0xffff;
      frame = (this.deps.protocol ?? modbusRtu).build({
        transaction: this.transaction,
        slave: this.job.slave,
        fc: this.job.fc,
        start: chunk.start,
        count: chunk.count,
      });
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
    const res = await this.deps.request(frame, {
      timeoutMs: this.job.timeoutMs,
      retries: this.job.retries,
      signal,
      onOutcome: (o) => recordOutcome(this.stats, o),
    });
    if (res.status === 'aborted') return null;
    if (res.status === 'error') return res.message; // e.g. not connected: no point continuing

    let changed = 0;
    if (res.status === 'ok' && res.parsed) {
      const f = res.parsed.fields;
      const data = (this.job.fc <= 2 ? f.bits : f.registers) as
        ArrayLike<number> | boolean[] | undefined;
      if (!data || data.length < chunk.count) {
        this.store.fail(
          chunk.offset,
          chunk.count,
          `Short response (${data?.length ?? 0} of ${chunk.count})`,
        );
        this.stats.other++;
      } else {
        const nums = Array.from(data as ArrayLike<number | boolean>, (v) =>
          v === true ? 1 : v === false ? 0 : v,
        );
        changed = this.store.apply(chunk.offset, nums.slice(0, chunk.count), this.deps.now());
      }
    } else {
      const why =
        res.status === 'exception'
          ? res.message
          : res.status === 'timeout'
            ? 'Timeout'
            : res.message || res.status;
      this.store.fail(chunk.offset, chunk.count, why);
    }
    this.handlers.onChunk?.(chunk, res, changed);
    return null;
  }
}
