import { app } from '../../app/state.svelte';
import { busUse } from '../../app/busUse.svelte';
import { onBusEvent, send } from '../../app/connection';
import { runExclusive } from '../../app/requestQueue';
import { getDb, getSetting, setSetting } from '../../store/db';
import { abortableSleep } from '../../util/sleep';
import { throttled } from '../../util/throttle';
import { pollRun } from '../poller/poller.svelte';
import { MAX_POINTS, type EventClass } from '../../transport/dnp3Outstation';
import { performDnp3Exchange } from './exchange';
import {
  Dnp3Master,
  defaultMasterConfig,
  newMasterStats,
  validateMasterConfig,
  type MasterConfig,
  type MasterStats,
} from './master';
import { Dnp3OutstationSim, type Dnp3Generator, type Dnp3SimStats } from './outstationEngine';

export type Dnp3Tab = 'master' | 'outstation';

export interface OutstationSettings {
  address: number;
  binaryCount: number;
  analogCount: number;
  counterCount: number;
  classes: { binary: EventClass; analog: EventClass; counter: EventClass };
  deadband: number;
  maxEvents: number;
}

const defaultOutstation = (): OutstationSettings => ({
  address: 10,
  binaryCount: 8,
  analogCount: 8,
  counterCount: 4,
  classes: { binary: 1, analog: 2, counter: 3 },
  deadband: 0,
  maxEvents: 100,
});

export const dnp3Ui = $state({
  tab: 'master' as Dnp3Tab,
  master: defaultMasterConfig() as MasterConfig,
  outstation: defaultOutstation(),
  generators: [] as Dnp3Generator[],
});

export const masterRun = $state({
  running: false,
  error: null as string | null,
  /** Nothing was scheduled after the first poll (intervals 0). */
  finished: false,
  /** Bumped (≤ 30 fps) when the tables should redraw. */
  version: 0,
  now: 0,
  stats: newMasterStats() as MasterStats,
});

export const simRun = $state({
  running: false,
  version: 0,
  stats: { frames: 0, answered: 0, ignored: 0, badCrc: 0 } as Dnp3SimStats,
  pending: { 1: 0, 2: 0, 3: 0 } as Record<1 | 2 | 3, number>,
  restart: true,
});

// ---- master ---------------------------------------------------------------------------------------------

let master: Dnp3Master | null = null;
export const getMaster = (): Dnp3Master | null => master;

const refreshMaster = throttled(() => {
  masterRun.now = performance.now();
  if (master) masterRun.stats = { ...master.stats, iin: [...master.stats.iin] };
  masterRun.version++;
}, 33);

/** Returns an error message, or null when polling started. */
export function startMaster(): string | null {
  if (master?.running) return 'Already polling';
  const problems = validateMasterConfig(dnp3Ui.master);
  if (Object.keys(problems).length) return Object.values(problems)[0]!;
  if (app.port.status !== 'connected')
    return 'Connect a port or open the Demo DNP3 outstation first';
  if (app.port.readOnlyBy) return `Transmit is disabled: ${app.port.readOnlyBy} is active`;
  if (busUse.dnp3Outstation || busUse.simulator)
    return "Stop the simulator or outstation first: it answers on this bus, so a master can't share it";
  if (pollRun.running) return 'Stop the Modbus poller first: only one master can poll a bus';

  const cfg: MasterConfig = JSON.parse(JSON.stringify(dnp3Ui.master));
  const m = new Dnp3Master(
    cfg,
    {
      now: () => performance.now(),
      sleep: abortableSleep,
      exchange: (frame, o) =>
        runExclusive(() =>
          performDnp3Exchange(
            { send, onRx: (cb) => onBusEvent((e) => e.dir === 'rx' && cb(e)) },
            frame,
            o,
          ),
        ),
    },
    {
      onChange: () => {
        refreshMaster.trigger();
        setTimeout(refreshMaster.trigger, 760); // let the change highlight fade out
      },
      onFatal: (message) => {
        masterRun.error = message;
        masterRun.running = false;
        busUse.dnp3Master = false;
        refreshMaster.trigger();
      },
      onFinished: () => {
        masterRun.finished = true;
        masterRun.running = false;
        busUse.dnp3Master = false;
        refreshMaster.trigger();
      },
    },
  );
  master = m;
  masterRun.error = null;
  masterRun.finished = false;
  masterRun.running = true;
  busUse.dnp3Master = true;
  m.start();
  return null;
}

export async function stopMaster(): Promise<void> {
  const m = master;
  if (!m) return;
  await m.stop();
  masterRun.running = false;
  busUse.dnp3Master = false;
  masterRun.stats = { ...m.stats, iin: [...m.stats.iin] };
  masterRun.version++;
}

/** Ask the running master for an integrity poll now. */
export function pollNow(): void {
  master?.requestIntegrity();
}

// ---- outstation -----------------------------------------------------------------------------------------

const refreshSim = throttled(() => {
  simRun.stats = { ...sim.stats };
  simRun.pending = sim.outstation.pendingEvents();
  simRun.restart = sim.outstation.restart;
  simRun.version++;
}, 100);

function outstationOptions(s: OutstationSettings) {
  return {
    address: s.address,
    binaryCount: s.binaryCount,
    analogCount: s.analogCount,
    counterCount: s.counterCount,
    classes: s.classes,
    analogDeadband: s.deadband,
    maxEvents: s.maxEvents,
  };
}

export const sim = new Dnp3OutstationSim(
  {
    send: (bytes) => runExclusive(() => send(bytes)),
    now: () => performance.now(),
    onChange: () => refreshSim.trigger(),
  },
  outstationOptions(dnp3Ui.outstation),
);

let unsubscribe: (() => void) | null = null;

/** Returns an error message, or null when the outstation started. */
export function startSim(): string | null {
  if (sim.isRunning) return null;
  const a = dnp3Ui.outstation.address;
  if (!Number.isInteger(a) || a < 0 || a > 65519) return 'The address must be 0–65519';
  if (app.port.status !== 'connected') return 'Connect a port or open a Demo port first';
  if (app.port.readOnlyBy) return `Transmit is disabled: ${app.port.readOnlyBy} is active`;
  if (masterRun.running || pollRun.running)
    return 'Stop the poller first: it would act as a master on the same bus';
  applyOutstationSettings();
  sim.setGenerators(dnp3Ui.generators);
  sim.start();
  unsubscribe = onBusEvent((e) => {
    if (e.dir === 'rx') sim.push(e.bytes, e.t);
  });
  simRun.running = true;
  busUse.dnp3Outstation = true;
  return null;
}

export function stopSim(): void {
  unsubscribe?.();
  unsubscribe = null;
  sim.stop();
  simRun.running = false;
  busUse.dnp3Outstation = false;
  touchSim();
}

const touchSim = () => {
  simRun.version++;
  refreshSim.trigger();
};

/** Copy the settings onto the running database. Table sizes keep the values that still fit. */
export function applyOutstationSettings(): void {
  const s = dnp3Ui.outstation;
  const o = sim.outstation;
  o.address = Math.max(0, Math.min(65519, Math.floor(s.address) || 0));
  o.resize('binary', s.binaryCount);
  o.resize('analog', s.analogCount);
  o.resize('counter', s.counterCount);
  Object.assign(o.classes, s.classes);
  o.analogDeadband = Math.max(0, Number(s.deadband) || 0);
  o.setMaxEvents(s.maxEvents);
  dnp3Ui.generators = dnp3Ui.generators.filter((g) =>
    g.kind === 'analog' ? g.index < o.analog.length : g.index < o.counters.length,
  );
  sim.setGenerators(dnp3Ui.generators);
  touchSim();
}

export const limits = { max: MAX_POINTS };

export function setBinary(i: number, v: boolean): void {
  sim.outstation.setBinary(i, v);
  touchSim();
}
export function setAnalog(i: number, v: number): void {
  dropGenerator('analog', i);
  sim.outstation.setAnalog(i, v);
  touchSim();
}
export function setCounter(i: number, v: number): void {
  dropGenerator('counter', i);
  sim.outstation.setCounter(i, v);
  touchSim();
}

function dropGenerator(kind: 'analog' | 'counter', index: number): void {
  const keep = dnp3Ui.generators.filter((g) => !(g.kind === kind && g.index === index));
  if (keep.length !== dnp3Ui.generators.length) {
    dnp3Ui.generators = keep;
    sim.setGenerators(keep);
  }
}

export function setGenerator(
  g: Dnp3Generator | null,
  kind: 'analog' | 'counter',
  index: number,
): void {
  dropGenerator(kind, index);
  if (g) {
    dnp3Ui.generators.push({ ...g });
    sim.setGenerators(dnp3Ui.generators);
  }
  touchSim();
}

export const generatorOf = (kind: 'analog' | 'counter', index: number, _v?: number) =>
  dnp3Ui.generators.find((g) => g.kind === kind && g.index === index);

export function clearEvents(): void {
  sim.outstation.clearEvents();
  touchSim();
}

/** Pretend the outstation rebooted: sets the restart bit again. */
export function simulateRestart(): void {
  sim.outstation.restart = true;
  touchSim();
}

// Neither role outlives the connection.
$effect.root(() => {
  $effect(() => {
    if (app.port.status === 'connected') return;
    if (masterRun.running) void stopMaster();
    if (simRun.running) stopSim();
  });
});

// ---- persistence ----------------------------------------------------------------------------------------

const KEY = 'dnp3';
let started = false;

interface Saved {
  tab?: string;
  master?: Partial<MasterConfig>;
  outstation?: Partial<OutstationSettings>;
  generators?: Dnp3Generator[];
  values?: { binary?: boolean[]; analog?: number[]; counters?: number[] };
}

const num = (v: unknown, d: number, lo: number, hi: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v))) : d;
const cls = (v: unknown, d: EventClass): EventClass =>
  v === 0 || v === 1 || v === 2 || v === 3 ? v : d;

export async function startDnp3Persistence(): Promise<void> {
  if (started) return;
  started = true;
  try {
    const s = await getSetting<Saved>(getDb(), KEY);
    if (s) {
      if (s.tab === 'master' || s.tab === 'outstation') dnp3Ui.tab = s.tab;
      const d = defaultMasterConfig();
      const m = s.master ?? {};
      dnp3Ui.master = {
        outstation: num(m.outstation, d.outstation, 0, 65519),
        master: num(m.master, d.master, 0, 65519),
        integrityMs: num(m.integrityMs, d.integrityMs, 0, 3_600_000),
        eventMs: num(m.eventMs, d.eventMs, 0, 3_600_000),
        classes: {
          1: m.classes?.[1] !== false,
          2: m.classes?.[2] !== false,
          3: m.classes?.[3] !== false,
        },
        timeoutMs: num(m.timeoutMs, d.timeoutMs, 50, 60_000),
        retries: num(m.retries, d.retries, 0, 10),
        clearRestart: m.clearRestart !== false,
        eventOnIin: m.eventOnIin !== false,
      };
      const o = s.outstation ?? {};
      const dd = defaultOutstation();
      dnp3Ui.outstation = {
        address: num(o.address, dd.address, 0, 65519),
        binaryCount: num(o.binaryCount, dd.binaryCount, 0, MAX_POINTS),
        analogCount: num(o.analogCount, dd.analogCount, 0, MAX_POINTS),
        counterCount: num(o.counterCount, dd.counterCount, 0, MAX_POINTS),
        classes: {
          binary: cls(o.classes?.binary, 1),
          analog: cls(o.classes?.analog, 2),
          counter: cls(o.classes?.counter, 3),
        },
        deadband: num(o.deadband, 0, 0, 1_000_000),
        maxEvents: num(o.maxEvents, 100, 1, MAX_POINTS),
      };
      applyOutstationSettings();
      if (Array.isArray(s.generators))
        dnp3Ui.generators = s.generators
          .filter(
            (g) =>
              g &&
              (g.kind === 'analog' || g.kind === 'counter') &&
              Number.isInteger(g.index) &&
              ['sine', 'ramp', 'counter', 'random'].includes(g.shape),
          )
          .slice(0, 200)
          .map((g) => ({
            kind: g.kind,
            index: g.index,
            shape: g.shape,
            min: num(g.min, 0, -1e9, 1e9),
            max: num(g.max, 100, -1e9, 1e9),
            periodS: Math.max(0.1, Number(g.periodS) || 10),
          }));
      applyOutstationSettings();
      const v = s.values;
      if (v) {
        // restored silently: loading is not a change, so no events
        const o2 = sim.outstation;
        v.binary?.slice(0, o2.binary.length).forEach((x, i) => (o2.binary[i] = x === true));
        v.analog
          ?.slice(0, o2.analog.length)
          .forEach((x, i) => (o2.analog[i] = num(x, 0, -2147483648, 2147483647)));
        v.counters
          ?.slice(0, o2.counters.length)
          .forEach((x, i) => (o2.counters[i] = num(x, 0, 0, 0xffffffff)));
      }
      touchSim();
    }
  } catch {
    /* storage unavailable */
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  $effect.root(() => {
    $effect(() => {
      void simRun.version;
      const data = $state.snapshot({
        tab: dnp3Ui.tab,
        master: dnp3Ui.master,
        outstation: dnp3Ui.outstation,
        generators: dnp3Ui.generators,
      });
      const values = {
        binary: [...sim.outstation.binary],
        analog: [...sim.outstation.analog],
        counters: [...sim.outstation.counters],
      };
      clearTimeout(timer);
      timer = setTimeout(() => setSetting(getDb(), KEY, { ...data, values }).catch(() => {}), 700);
    });
  });
}
