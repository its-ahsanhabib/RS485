import { liveQuery } from 'dexie';
import type uPlot from 'uplot';
import { getDb, getSetting, setSetting } from '../../store/db';
import { loadCapture } from '../../store/repo';
import { throttled } from '../../util/throttle';
import { toast } from '../../ui/toasts.svelte';
import type { RegisterMapEntry } from '../../store/types';
import { pollSamples } from '../poller/poller.svelte';
import { sniffFrames } from '../sniffer/sniffer.svelte';
import { extractSamples } from './extract';
import { buildReplayStore } from './replay';
import { SeriesStore } from './seriesStore';

export const WINDOWS: ReadonlyArray<{ sec: number; label: string }> = [
  { sec: 10, label: '10 s' },
  { sec: 60, label: '1 min' },
  { sec: 600, label: '10 min' },
  { sec: 0, label: 'All' },
];

export const plotUi = $state({
  source: 'live' as 'live' | 'replay',
  /** Rolling window in seconds; 0 = everything. */
  windowSec: 60,
  yMode: 'auto' as 'auto' | 'fixed',
  yMin: 0,
  yMax: 100,
  /** Display frozen at the moment of pausing (data keeps being collected). */
  paused: false,
  /** Zoomed/panned view in Unix seconds. null = follow the live window / fit everything. */
  xView: null as { min: number; max: number } | null,
  /** Register map used to pull values out of sniffed and replayed frames. */
  mapId: null as string | null,
  replayId: '',
  replayName: '',
  replayLoading: false,
  /** Series (by key) switched off in the legend. */
  hidden: {} as Record<string, boolean>,
  /** Bumped (throttled) when data arrives, for the legend and table. */
  tick: 0,
});

export const liveStore = new SeriesStore();
export const plotData = $state({ replay: null as SeriesStore | null });

export const activeStore = (): SeriesStore =>
  plotUi.source === 'replay' && plotData.replay ? plotData.replay : liveStore;

/** Entries of the selected register map, kept current from IndexedDB. */
export const plotMap = $state({ entries: [] as RegisterMapEntry[], name: '' });

/** The X range the charts currently show (Unix seconds); read by the CSV export. Not reactive. */
export const view = { x0: 0, x1: 0 };
/** The live uPlot instances by unit (for the PNG export). Not reactive. */
// eslint-disable-next-line svelte/prefer-svelte-reactivity -- a plain registry, deliberately not reactive
export const charts = new Map<string, uPlot>();

const toWallSec = (t: number) => (performance.timeOrigin + t) / 1000;
export const nowSec = () => (performance.timeOrigin + performance.now()) / 1000;

const bump = throttled(() => {
  plotUi.tick++;
}, 200);

let attached = false;
/** Start collecting plot data from the poller and the sniffer (runs even while the Plot page is closed). */
export function attachPlotSources(): void {
  if (attached) return;
  attached = true;
  pollSamples.on((batch) => {
    let t = 0;
    for (const s of batch) t = Math.max(t, s.t);
    liveStore.addBatch(toWallSec(t), batch);
    bump.trigger();
  });
  sniffFrames.on(({ frame, fields, tAbs }) => {
    if (frame.kind !== 'response' || frame.slave === null || plotMap.entries.length === 0) return;
    const samples = extractSamples(frame.slave, fields, plotMap.entries);
    if (samples.length === 0) return;
    liveStore.addBatch(toWallSec(tAbs), samples);
    bump.trigger();
  });
}

// ---- view control -------------------------------------------------------------------------------

/** The X range being shown right now, whatever the mode. */
export function currentView(): { min: number; max: number } {
  return { min: view.x0, max: view.x1 > view.x0 ? view.x1 : view.x0 + 1 };
}

export function setView(min: number, max: number): void {
  if (!(max > min)) return;
  plotUi.xView = { min, max };
}

/** Back to following the live window (or fitting the whole replay). */
export function resetView(): void {
  plotUi.xView = null;
  plotUi.paused = false;
}

export function zoom(factor: number): void {
  const v = plotUi.xView ?? currentView();
  const mid = (v.min + v.max) / 2;
  const half = ((v.max - v.min) / 2) * factor;
  setView(mid - half, mid + half);
}

export function pan(fraction: number): void {
  const v = plotUi.xView ?? currentView();
  const d = (v.max - v.min) * fraction;
  setView(v.min + d, v.max + d);
}

export function togglePause(): void {
  if (plotUi.paused) resetView();
  else {
    plotUi.paused = true;
    const v = currentView();
    setView(v.min, v.max);
  }
}

export function clearLive(): void {
  liveStore.clear();
  plotUi.hidden = {};
  plotUi.xView = null;
  plotUi.paused = false;
  plotUi.tick++;
}

export function setSource(source: 'live' | 'replay'): void {
  plotUi.source = source;
  plotUi.xView = null;
  plotUi.paused = false;
}

// ---- replay -------------------------------------------------------------------------------------

export async function loadReplay(captureId: string): Promise<void> {
  if (!captureId) return;
  plotUi.replayLoading = true;
  try {
    const db = getDb();
    const cap = await loadCapture(db, captureId);
    if (!cap) throw new Error('Capture not found');
    const map = plotUi.mapId ? await db.registerMaps.get(plotUi.mapId) : undefined;
    if (!map) {
      toast(
        'error',
        'Choose a register map first: it says which registers to plot and how to decode them.',
      );
      return;
    }
    const store = buildReplayStore(cap, map.entries);
    plotData.replay = store;
    plotUi.replayId = captureId;
    plotUi.replayName = cap.name;
    plotUi.source = 'replay';
    plotUi.xView = null;
    plotUi.hidden = {};
    plotUi.tick++;
    if (store.rows === 0) {
      toast(
        'info',
        `Nothing to plot in "${cap.name}". The map's entries need "Plot" ticked and must match the slave, table and addresses of the responses in the capture.`,
      );
    }
  } catch (e) {
    toast('error', `Could not open the capture: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    plotUi.replayLoading = false;
  }
}

// ---- keep `plotMap` in step with the selected map, and persist the settings -----------------------

let mapSub: { unsubscribe(): void } | null = null;
let mapSubId: string | null | undefined;
$effect.root(() => {
  $effect(() => {
    const id = plotUi.mapId;
    if (id === mapSubId) return;
    mapSubId = id;
    mapSub?.unsubscribe();
    mapSub = null;
    if (!id) {
      plotMap.entries = [];
      plotMap.name = '';
      return;
    }
    mapSub = liveQuery(() => getDb().registerMaps.get(id)).subscribe({
      next: (m) => {
        plotMap.entries = m?.entries ?? [];
        plotMap.name = m?.name ?? '';
      },
      error: () => {},
    });
  });
});

const KEY = 'plotSettings';
let started = false;
export async function startPlotPersistence(): Promise<void> {
  if (started) return;
  started = true;
  try {
    const s = await getSetting<
      Partial<{
        windowSec: number;
        yMode: string;
        yMin: number;
        yMax: number;
        mapId: string | null;
      }>
    >(getDb(), KEY);
    if (s) {
      if (WINDOWS.some((w) => w.sec === s.windowSec)) plotUi.windowSec = s.windowSec!;
      if (s.yMode === 'auto' || s.yMode === 'fixed') plotUi.yMode = s.yMode;
      if (Number.isFinite(s.yMin)) plotUi.yMin = s.yMin!;
      if (Number.isFinite(s.yMax)) plotUi.yMax = s.yMax!;
      if (typeof s.mapId === 'string') plotUi.mapId = s.mapId;
    }
  } catch {
    /* storage unavailable */
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  $effect.root(() => {
    $effect(() => {
      const v = {
        windowSec: plotUi.windowSec,
        yMode: plotUi.yMode,
        yMin: plotUi.yMin,
        yMax: plotUi.yMax,
        mapId: plotUi.mapId,
      };
      clearTimeout(timer);
      timer = setTimeout(() => setSetting(getDb(), KEY, v).catch(() => {}), 500);
    });
  });
}
