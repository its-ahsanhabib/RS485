import { app, persistUi } from '../../app/state.svelte';
import { onBusEvent, onLineError, sendDmxPacketNow } from '../../app/connection';
import { DmxReceiver, type DmxMonitorStats } from './receiver';
import {
  FIXTURE_PRESETS,
  chaseFrame,
  crossfade,
  normalizeValues,
  sanitizeShow,
  patchProblems,
  nextFreeAddress,
  type Chase,
  type PatchedFixture,
  type Scene,
} from './show';
import { runExclusive } from '../../app/requestQueue';
import { getDb, getSetting, setSetting } from '../../store/db';
import { abortableSleep } from '../../util/sleep';
import {
  DEFAULT_BREAK_MS,
  DMX_BUS,
  DMX_CHANNELS,
  DmxSender,
  type BreakMethod,
  isDmxBus,
  maxRefreshHz,
} from '../../protocols/dmx';

export const dmx = $state({
  running: false,
  slots: DMX_CHANNELS,
  hz: 30,
  breakMs: DEFAULT_BREAK_MS,
  breakMethod: 'signal' as BreakMethod,
  packets: 0,
  error: null as string | null,
  /** Page of 32 channels shown in the slider grid (0–15). */
  page: 0,
  /** Bumped whenever a channel value changes (sliders and the overview redraw). */
  version: 0,
});

/** The universe: channel 1 is index 0. Plain typed array; `dmx.version` tells the UI it changed. */
export const values = new Uint8Array(DMX_CHANNELS);

let sender: DmxSender | null = null;

const touch = () => {
  dmx.version++;
};

export function setChannel(channel: number, value: number): void {
  if (channel < 1 || channel > DMX_CHANNELS) return;
  values[channel - 1] = Math.max(0, Math.min(255, Math.round(value)));
  touch();
}

export function setRange(from: number, to: number, value: number): void {
  const a = Math.max(1, Math.min(from, to));
  const b = Math.min(DMX_CHANNELS, Math.max(from, to));
  values.fill(Math.max(0, Math.min(255, Math.round(value))), a - 1, b);
  touch();
}

/** A gradient 0…255 across channels `from..to`. */
export function ramp(from: number, to: number): void {
  const a = Math.max(1, Math.min(from, to));
  const b = Math.min(DMX_CHANNELS, Math.max(from, to));
  for (let c = a; c <= b; c++)
    values[c - 1] = b === a ? 255 : Math.round(((c - a) / (b - a)) * 255);
  touch();
}

export const maxHz = (): number => maxRefreshHz(dmx.slots, dmx.breakMs, dmx.breakMethod);

/** Switch the serial settings to DMX (only possible while disconnected: they apply when the port opens). */
export function applyDmxBus(): boolean {
  if (app.port.status === 'connected') return false;
  Object.assign(app.bus, DMX_BUS);
  persistUi();
  return true;
}

export const busOk = (): boolean => isDmxBus(app.bus);

/** Returns an error message, or null when sending started. */
export function startDmx(): string | null {
  if (sender?.running) return null;
  if (app.port.status !== 'connected') return 'Connect a port first (top bar)';
  if (!busOk())
    return 'The serial settings must be 250000 baud, 8 data bits, no parity, 2 stop bits';
  if (app.port.readOnlyBy) return `Transmit is disabled: ${app.port.readOnlyBy} is active`;
  if (monitor.running) return 'Stop the receive monitor first';
  dmx.error = null;
  dmx.packets = 0;
  sender = new DmxSender(
    {
      now: () => performance.now(),
      sleep: abortableSleep,
      sendBreak: async () => {
        throw new Error('unused'); // every packet goes through sendPacket
      },
      send: async () => {
        throw new Error('unused');
      },
      // BREAK and the packet go out as one unit; other requests wait their turn between packets
      sendPacket: (ms, frame, method) => runExclusive(() => sendDmxPacketNow(method, ms, frame)),
    },
    { slots: dmx.slots, hz: dmx.hz, breakMs: dmx.breakMs, breakMethod: dmx.breakMethod },
    () => values,
    {
      onPacket: (n) => {
        if (n % 5 === 0 || n < 5) dmx.packets = n;
      },
      onError: (m) => {
        dmx.error = m;
        dmx.running = false;
      },
    },
  );
  dmx.running = true;
  sender.start();
  return null;
}

export async function stopDmx(): Promise<void> {
  const s = sender;
  if (!s) return;
  await s.stop();
  dmx.packets = s.packets;
  dmx.running = false;
}

/** Slots, rate and break can be changed while sending; they apply from the next packet. */
export function applySettings(): void {
  if (sender)
    sender.opts = {
      slots: dmx.slots,
      hz: dmx.hz,
      breakMs: dmx.breakMs,
      breakMethod: dmx.breakMethod,
    };
}

// Sending cannot outlive the connection.
$effect.root(() => {
  $effect(() => {
    if (app.port.status !== 'connected' && dmx.running) void stopDmx();
  });
});

// ---- scenes, chases and fixtures ---------------------------------------------------------------------

export const show = $state({
  scenes: [] as Scene[],
  chases: [] as Chase[],
  fixtures: [] as PatchedFixture[],
  /** Default fade for recalling a scene, in ms. */
  fadeMs: 1000,
  /** The chase that is playing, if any. */
  playing: null as { chaseId: string; step: number; fading: boolean } | null,
});

const uid = (p: string) =>
  `${p}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
let animation: ReturnType<typeof setInterval> | null = null;

function stopAnimation(): void {
  if (animation) clearInterval(animation);
  animation = null;
  show.playing = null;
}

/** Run `step(elapsedMs)` about 40 times a second until it returns true. Replaces any fade or chase. */
function animate(step: (elapsedMs: number) => boolean): void {
  stopAnimation();
  const t0 = performance.now();
  let finished = false;
  const tick = () => {
    finished = step(performance.now() - t0);
    touch();
    if (finished) stopAnimation();
  };
  tick();
  if (!finished) animation = setInterval(tick, 25);
}

export function saveScene(name: string): Scene {
  const scene: Scene = {
    id: uid('scene'),
    name: name.trim() || `Scene ${show.scenes.length + 1}`,
    values: Array.from(values),
  };
  show.scenes.push(scene);
  return scene;
}

export function deleteScene(id: string): void {
  show.scenes = show.scenes.filter((s) => s.id !== id);
}

export function renameScene(id: string, name: string): void {
  const s = show.scenes.find((x) => x.id === id);
  if (s && name.trim()) s.name = name.trim();
}

/** Overwrite a scene with the current levels. */
export function updateScene(id: string): void {
  const s = show.scenes.find((x) => x.id === id);
  if (s) s.values = Array.from(values);
}

/** Fade the universe to a scene over `fadeMs` (0 = jump). */
export function recallScene(id: string, fadeMs = show.fadeMs): void {
  const scene = show.scenes.find((s) => s.id === id);
  if (!scene) return;
  const from = Uint8Array.from(values);
  const to = normalizeValues(scene.values);
  const ms = Math.max(0, fadeMs);
  animate((t) => {
    crossfade(from, to, ms === 0 ? 1 : t / ms, values);
    return ms === 0 || t >= ms;
  });
}

export function addChase(name: string): Chase {
  const chase: Chase = {
    id: uid('chase'),
    name: name.trim() || `Chase ${show.chases.length + 1}`,
    steps: [],
    loop: true,
  };
  show.chases.push(chase);
  return chase;
}

export function deleteChase(id: string): void {
  if (show.playing?.chaseId === id) stopChase();
  show.chases = show.chases.filter((c) => c.id !== id);
}

export function playChase(id: string): void {
  const chase = show.chases.find((c) => c.id === id);
  if (!chase) return;
  const start = Uint8Array.from(values);
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- a throwaway lookup, not state
  const scenes = new Map(
    show.scenes.map((s) => [s.id, { ...s, values: normalizeValues(s.values) }]),
  );
  const plain: Chase = JSON.parse(JSON.stringify(chase));
  const frame = new Uint8Array(DMX_CHANNELS);
  animate((t) => {
    const pos = chaseFrame(plain, scenes, start, t, frame);
    values.set(frame);
    show.playing = pos.done ? null : { chaseId: id, step: pos.step, fading: pos.fading };
    return pos.done;
  });
}

export function stopChase(): void {
  stopAnimation();
}

export function addFixture(presetId: string, name?: string): PatchedFixture | null {
  const preset = FIXTURE_PRESETS.find((p) => p.id === presetId);
  if (!preset) return null;
  const address = nextFreeAddress(show.fixtures, preset.channels.length);
  if (address === null) return null;
  const n = show.fixtures.filter((f) => f.presetId === presetId).length + 1;
  const f: PatchedFixture = {
    id: uid('fix'),
    presetId,
    name: name?.trim() || `${preset.name.replace(/ \(.*/, '')} ${n}`,
    address,
  };
  show.fixtures.push(f);
  return f;
}

export function removeFixture(id: string): void {
  show.fixtures = show.fixtures.filter((f) => f.id !== id);
}

export const fixtureProblems = () => patchProblems(show.fixtures);

// ---- receive monitor ---------------------------------------------------------------------------------

export const monitor = $state({
  running: false,
  stats: null as DmxMonitorStats | null,
  /** Bumped for every packet received (the display redraws). */
  version: 0,
  lastStartCode: null as number | null,
});
/** Slots of the last packet received. */
export const lastPacket = new Uint8Array(DMX_CHANNELS);

let stopMonitorFn: (() => void) | null = null;

/** Returns an error message, or null when monitoring started. */
export function startMonitor(): string | null {
  if (monitor.running) return null;
  if (app.port.status !== 'connected') return 'Connect a port first (top bar)';
  if (!busOk())
    return 'The serial settings must be 250000 baud, 8 data bits, no parity, 2 stop bits';
  if (dmx.running) return 'Stop sending first';
  const receiver = new DmxReceiver((p) => {
    lastPacket.fill(0);
    lastPacket.set(p.slots);
    monitor.lastStartCode = p.startCode;
    monitor.version++;
  });
  const offData = onBusEvent((e) => {
    if (e.dir === 'rx') receiver.push(e.bytes);
  });
  const offBreak = onLineError((e) => {
    if (e.name === 'BreakError') receiver.breakSeen(e.t);
  });
  const timer = setInterval(() => (monitor.stats = { ...receiver.stats }), 250);
  stopMonitorFn = () => {
    offData();
    offBreak();
    clearInterval(timer);
    receiver.flush();
    monitor.stats = { ...receiver.stats };
  };
  monitor.stats = { ...receiver.stats };
  monitor.running = true;
  return null;
}

export function stopMonitor(): void {
  stopMonitorFn?.();
  stopMonitorFn = null;
  monitor.running = false;
}

/** Copy the last received packet into the output levels. */
export function useReceivedAsOutput(): void {
  values.set(lastPacket);
  touch();
}

$effect.root(() => {
  $effect(() => {
    if (app.port.status !== 'connected' && monitor.running) stopMonitor();
  });
});

// ---- persistence of the scene -------------------------------------------------------------------

const KEY = 'dmxScene';
const SHOW_KEY = 'dmxShow';
let started = false;
export async function startDmxPersistence(): Promise<void> {
  if (started) return;
  started = true;
  try {
    const s = await getSetting<{
      slots?: number;
      hz?: number;
      breakMs?: number;
      breakMethod?: string;
      values?: number[];
    }>(getDb(), KEY);
    if (s) {
      if (Number.isInteger(s.slots) && s.slots! >= 1 && s.slots! <= DMX_CHANNELS)
        dmx.slots = s.slots!;
      if (Number.isFinite(s.hz) && s.hz! > 0) dmx.hz = s.hz!;
      if (Number.isFinite(s.breakMs) && s.breakMs! > 0) dmx.breakMs = s.breakMs!;
      if (s.breakMethod === 'signal' || s.breakMethod === 'baud') dmx.breakMethod = s.breakMethod;
      if (Array.isArray(s.values))
        s.values
          .slice(0, DMX_CHANNELS)
          .forEach((v, i) => (values[i] = Math.max(0, Math.min(255, Math.round(Number(v) || 0)))));
      touch();
    }
  } catch {
    /* storage unavailable */
  }
  try {
    const data = sanitizeShow(await getSetting(getDb(), SHOW_KEY));
    show.scenes = data.scenes;
    show.chases = data.chases;
    show.fixtures = data.fixtures;
    show.fadeMs = data.fadeMs;
  } catch {
    /* storage unavailable */
  }
  let showTimer: ReturnType<typeof setTimeout> | undefined;
  $effect.root(() => {
    $effect(() => {
      // a plain copy: IndexedDB cannot store the reactive proxies
      const data = $state.snapshot({
        scenes: show.scenes,
        chases: show.chases,
        fixtures: show.fixtures,
        fadeMs: show.fadeMs,
      });
      clearTimeout(showTimer);
      showTimer = setTimeout(() => setSetting(getDb(), SHOW_KEY, data).catch(() => {}), 600);
    });
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  $effect.root(() => {
    $effect(() => {
      void dmx.version;
      const scene = {
        slots: dmx.slots,
        hz: dmx.hz,
        breakMs: dmx.breakMs,
        breakMethod: dmx.breakMethod,
        values: Array.from(values),
      };
      clearTimeout(timer);
      timer = setTimeout(() => setSetting(getDb(), KEY, scene).catch(() => {}), 600);
    });
  });
}
