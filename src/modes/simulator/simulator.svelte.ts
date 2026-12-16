import { app } from '../../app/state.svelte';
import { busUse } from '../../app/busUse.svelte';
import { onBusEvent, send } from '../../app/connection';
import { runExclusive } from '../../app/requestQueue';
import { getDb, getSetting, setSetting } from '../../store/db';
import { throttled } from '../../util/throttle';
import { pollRun } from '../poller/poller.svelte';
import {
  SlaveSimulator,
  loadDemoData,
  newSimStats,
  type GeneratorSpec,
  type SimProtocol,
  type SimStats,
} from './engine';

export type SimTable = 'holding' | 'input' | 'coils' | 'discrete';

export const simUi = $state({
  running: false,
  unit: 1,
  protocol: 'rtu' as SimProtocol,
  table: 'holding' as SimTable,
  /** First address shown in the table. */
  from: 0,
  generators: [] as GeneratorSpec[],
  /** Bumped (≤ 10 fps) when anything the page shows has changed. */
  version: 0,
  stats: newSimStats() as SimStats,
});

const refresh = throttled(() => {
  simUi.stats = { ...engine.stats };
  simUi.version++;
}, 100);

export const engine = new SlaveSimulator({
  // replies share the request queue with everything else that transmits
  send: (bytes) => runExclusive(() => send(bytes)),
  now: () => performance.now(),
  bus: () => ({ ...app.bus }),
  onChange: () => refresh.trigger(),
});

const touch = () => {
  simUi.version++;
  refresh.trigger();
};

let unsubscribe: (() => void) | null = null;

/** Returns an error message, or null when the simulator started. */
export function startSimulator(): string | null {
  if (engine.isRunning) return null;
  if (app.port.status !== 'connected')
    return 'Connect a port first (top bar), or open the Demo master';
  if (app.port.readOnlyBy) return `Transmit is disabled: ${app.port.readOnlyBy} is active`;
  if (busUse.dnp3Master)
    return 'Stop the DNP3 master first: it would act as a master on the same bus';
  if (pollRun.running) return 'Stop the poller first: it would act as a master on the same bus';
  engine.setUnit(simUi.unit);
  engine.setProtocol(effectiveProtocol());
  engine.setGenerators(simUi.generators);
  engine.start();
  unsubscribe = onBusEvent((e) => {
    if (e.dir === 'rx') engine.push(e.bytes, e.t);
  });
  simUi.running = true;
  busUse.simulator = true;
  return null;
}

export function stopSimulator(): void {
  unsubscribe?.();
  unsubscribe = null;
  engine.stop();
  simUi.running = false;
  busUse.simulator = false;
  simUi.stats = { ...engine.stats };
  touch();
}

export function setUnit(id: number): void {
  engine.setUnit(id);
  simUi.unit = engine.unit;
}
/** A link that carries Modbus TCP decides the framing; otherwise the user's choice. */
export const effectiveProtocol = (): SimProtocol => (app.port.modbusTcp ? 'tcp' : simUi.protocol);

export function setProtocol(p: SimProtocol): void {
  simUi.protocol = p;
  engine.setProtocol(effectiveProtocol());
}

// ---- the register memory ---------------------------------------------------------------------------

const array = (t: SimTable): Uint16Array | Uint8Array =>
  t === 'holding'
    ? engine.mem.holding
    : t === 'input'
      ? engine.mem.input
      : t === 'coils'
        ? engine.mem.coils
        : engine.mem.discrete;
const isBits = (t: SimTable) => t === 'coils' || t === 'discrete';

/** Stored value, or null for a generated register (its value changes by itself). */
export function valueAt(t: SimTable, addr: number, _version?: number): number {
  return array(t)[addr] ?? 0;
}

export function generatorAt(
  t: SimTable,
  addr: number,
  _version?: number,
): GeneratorSpec | undefined {
  return t === 'holding' || t === 'input'
    ? simUi.generators.find((g) => g.table === t && g.addr === addr)
    : undefined;
}

/** Set one register. A register with a generator loses it (like a write from a master would). */
export function setValue(t: SimTable, addr: number, value: number): void {
  if (addr < 0 || addr > 65535) return;
  const v = isBits(t) ? (value ? 1 : 0) : Math.max(0, Math.min(65535, Math.round(value)));
  array(t)[addr] = v;
  if (t === 'holding' || t === 'input') {
    const keep = simUi.generators.filter((g) => !(g.table === t && g.addr === addr));
    if (keep.length !== simUi.generators.length) {
      simUi.generators = keep;
      engine.setGenerators(keep);
    }
  }
  touch();
}

export function fillRange(t: SimTable, from: number, to: number, value: number): void {
  const a = Math.max(0, Math.min(from, to));
  const b = Math.min(65535, Math.max(from, to));
  array(t).fill(
    isBits(t) ? (value ? 1 : 0) : Math.max(0, Math.min(65535, Math.round(value))),
    a,
    b + 1,
  );
  touch();
}

export function clearAll(): void {
  for (const t of ['holding', 'input', 'coils', 'discrete'] as const) array(t).fill(0);
  simUi.generators = [];
  engine.setGenerators([]);
  touch();
}

export function loadDemo(): void {
  loadDemoData(engine.mem, 200);
  touch();
}

export function addGenerator(g: GeneratorSpec): void {
  const rest = simUi.generators.filter((x) => !(x.table === g.table && x.addr === g.addr));
  simUi.generators = [...rest, g];
  engine.setGenerators(simUi.generators);
  touch();
}

export function removeGenerator(i: number): void {
  simUi.generators = simUi.generators.filter((_, k) => k !== i);
  engine.setGenerators(simUi.generators);
  touch();
}

// The simulator cannot outlive the connection.
$effect.root(() => {
  $effect(() => {
    if (app.port.status !== 'connected' && simUi.running) stopSimulator();
  });
});

// ---- persistence ----------------------------------------------------------------------------------

const KEY = 'simulatorState';
const MAX_SAVED = 20_000;

interface Saved {
  unit?: number;
  protocol?: SimProtocol;
  generators?: GeneratorSpec[];
  tables?: Partial<Record<SimTable, Record<string, number>>>;
}

function snapshot(): Saved {
  const tables: Partial<Record<SimTable, Record<string, number>>> = {};
  let n = 0;
  for (const t of ['holding', 'input', 'coils', 'discrete'] as const) {
    const a = array(t);
    const o: Record<string, number> = {};
    for (let i = 0; i < a.length && n < MAX_SAVED; i++) {
      if (a[i]) {
        o[i] = a[i]!;
        n++;
      }
    }
    tables[t] = o;
  }
  return {
    unit: simUi.unit,
    protocol: simUi.protocol,
    generators: $state.snapshot(simUi.generators),
    tables,
  };
}

let started = false;
export async function startSimulatorPersistence(): Promise<void> {
  if (started) return;
  started = true;
  try {
    const s = await getSetting<Saved>(getDb(), 'simulatorState');
    if (s) {
      if (Number.isInteger(s.unit)) setUnit(s.unit!);
      if (s.protocol === 'rtu' || s.protocol === 'ascii' || s.protocol === 'tcp')
        setProtocol(s.protocol);
      if (Array.isArray(s.generators)) {
        simUi.generators = s.generators.filter(
          (g) =>
            g &&
            (g.table === 'holding' || g.table === 'input') &&
            Number.isInteger(g.addr) &&
            ['sine', 'ramp', 'counter', 'random'].includes(g.kind),
        );
        engine.setGenerators(simUi.generators);
      }
      for (const [t, vals] of Object.entries(s.tables ?? {})) {
        if (!['holding', 'input', 'coils', 'discrete'].includes(t) || !vals) continue;
        for (const [a, v] of Object.entries(vals)) {
          const addr = Number(a);
          if (Number.isInteger(addr) && addr >= 0 && addr <= 65535)
            array(t as SimTable)[addr] = isBits(t as SimTable)
              ? v
                ? 1
                : 0
              : Math.max(0, Math.min(65535, Math.round(Number(v) || 0)));
        }
      }
      touch();
    }
  } catch {
    /* storage unavailable */
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  $effect.root(() => {
    $effect(() => {
      void simUi.version;
      void simUi.unit;
      void simUi.protocol;
      clearTimeout(timer);
      timer = setTimeout(() => setSetting(getDb(), KEY, snapshot()).catch(() => {}), 800);
    });
  });
}
