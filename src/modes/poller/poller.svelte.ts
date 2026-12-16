import { liveQuery } from 'dexie';
import { app } from '../../app/state.svelte';
import { busUse } from '../../app/busUse.svelte';
import { request } from '../../app/exchange';
import { getDb, getSetting, setSetting } from '../../store/db';
import { Emitter } from '../../util/emitter';
import { abortableSleep } from '../../util/sleep';
import { throttled } from '../../util/throttle';
import { modbusRtu } from '../../protocols/modbusRtu';
import { modbusTcp } from '../../protocols/modbusTcp';
import { collectSamples, type PollSample } from './pollRows';
import type { PollJob, RegisterMapEntry } from '../../store/types';
import {
  Poller,
  defaultJob,
  newStats,
  resolveJob,
  validatePollJob,
  type PollStats,
  type PollerDeps,
  type ResolvedJob,
} from './pollEngine';

/** Plottable values, once per completed cycle. The plot mode subscribes here. */
export const pollSamples = new Emitter<PollSample[]>();

/** What the user is editing. Survives mode switches and (via settings) reloads. */
export const pollUi = $state({ draft: defaultJob() as PollJob });

/** What is (or was last) running, for the results grid. */
export const pollRun = $state({
  running: false,
  error: null as string | null,
  /** Bumped (≤ 30 fps) whenever the grid should redraw. */
  version: 0,
  now: 0,
  stats: newStats() as PollStats,
  job: null as ResolvedJob | null,
  rangeSize: 0,
});

/** Entries of the register map selected in the job form, kept current from IndexedDB. */
export const pollMap = $state({
  id: null as string | null,
  name: '',
  entries: [] as RegisterMapEntry[],
});

let poller: Poller | null = null;
export const getPoller = (): Poller | null => poller;

const refresh = throttled(() => {
  pollRun.now = performance.now();
  if (poller) pollRun.stats = { ...poller.stats };
  pollRun.version++;
}, 33);

const framing = () => (app.port.modbusTcp ? modbusTcp : modbusRtu);

const deps: PollerDeps = {
  now: () => performance.now(),
  get protocol() {
    return framing();
  },
  request: (frame, o) =>
    request(framing(), frame, {
      timeoutMs: o.timeoutMs,
      retries: o.retries,
      signal: o.signal,
      onOutcome: o.onOutcome,
    }),
  sleep: abortableSleep,
};

export function startPolling(job: PollJob): string | null {
  if (poller?.running) return 'Already polling';
  const problems = validatePollJob(job);
  if (Object.keys(problems).length) return Object.values(problems)[0]!;
  if (app.port.status !== 'connected') return 'Connect a port or open the Demo Modbus slave first';
  if (app.port.readOnlyBy) return `Transmit is disabled: ${app.port.readOnlyBy} is active`;
  if (busUse.dnp3Outstation) return 'Stop the DNP3 outstation first: it answers on this bus';
  if (busUse.simulator)
    return "Stop the Simulator first: it answers requests on this bus, so a master can't share it";

  const resolved = resolveJob(job);
  const p = new Poller(job, deps, {
    onChunk: (_c, _r, changed) => {
      refresh.trigger();
      if (changed > 0) setTimeout(refresh.trigger, 760); // let the change highlight fade out
    },
    onCycle: (_n, startedAt) => {
      const samples = collectSamples(resolved, p.store, pollMap.entries, startedAt);
      if (samples.length) pollSamples.emit(samples);
      refresh.trigger();
    },
    onFatal: (message) => {
      pollRun.error = message;
      pollRun.running = false;
      refresh.trigger();
    },
  });
  poller = p;
  pollRun.job = resolved;
  pollRun.rangeSize = resolved.count;
  pollRun.error = null;
  pollRun.running = true;
  pollRun.stats = newStats();
  p.start();
  refresh.trigger();
  return null;
}

export async function stopPolling(): Promise<void> {
  const p = poller;
  if (!p) return;
  await p.stop();
  pollRun.running = false;
  pollRun.now = performance.now();
  pollRun.stats = { ...p.stats };
  pollRun.version++;
}

// Polling cannot outlive its connection.
$effect.root(() => {
  $effect(() => {
    if (app.port.status !== 'connected' && pollRun.running) void stopPolling();
  });
});

// Keep `pollMap` in step with the selected map in IndexedDB.
let mapSub: { unsubscribe(): void } | null = null;
let mapSubId: string | null | undefined;
$effect.root(() => {
  $effect(() => {
    const id = pollUi.draft.registerMapId ?? null;
    if (id === mapSubId) return;
    mapSubId = id;
    mapSub?.unsubscribe();
    mapSub = null;
    pollMap.id = id;
    if (!id) {
      pollMap.name = '';
      pollMap.entries = [];
      return;
    }
    mapSub = liveQuery(() => getDb().registerMaps.get(id)).subscribe({
      next: (m) => {
        pollMap.name = m?.name ?? '';
        pollMap.entries = m?.entries ?? [];
        pollRun.version++;
      },
      error: () => {},
    });
  });
});

// ---- auto-save of the (unsaved) job form --------------------------------------------------------

const KEY = 'pollerDraft';
let persistStarted = false;
export async function startPollerPersistence(): Promise<void> {
  if (persistStarted) return;
  persistStarted = true;
  try {
    const d = await getSetting<PollJob>(getDb(), KEY);
    if (d && typeof d === 'object' && Object.keys(validatePollJob(d)).length === 0) {
      pollUi.draft = { ...defaultJob(), ...d };
    }
  } catch {
    /* storage unavailable */
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  $effect.root(() => {
    $effect(() => {
      const d = $state.snapshot(pollUi.draft);
      clearTimeout(timer);
      timer = setTimeout(() => setSetting(getDb(), KEY, d).catch(() => {}), 500);
    });
  });
}
