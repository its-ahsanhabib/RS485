import { app, persistUi } from '../../app/state.svelte';
import { send, sendBreak } from '../../app/connection';
import { runExclusive } from '../../app/requestQueue';
import { getDb, getSetting, setSetting } from '../../store/db';
import { abortableSleep } from '../../util/sleep';
import {
  DEFAULT_BREAK_MS,
  DMX_BUS,
  DMX_CHANNELS,
  DmxSender,
  isDmxBus,
  maxRefreshHz,
} from '../../protocols/dmx';

export const dmx = $state({
  running: false,
  slots: DMX_CHANNELS,
  hz: 30,
  breakMs: DEFAULT_BREAK_MS,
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

export const maxHz = (): number => maxRefreshHz(dmx.slots, dmx.breakMs);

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
  dmx.error = null;
  dmx.packets = 0;
  sender = new DmxSender(
    {
      now: () => performance.now(),
      sleep: abortableSleep,
      sendBreak: (ms) => sendBreak(ms, { silent: true }),
      send: (b) => send(b, { silent: true }),
      // BREAK and the packet go out as one unit; other requests wait their turn between packets
      sendPacket: (ms, frame) =>
        runExclusive(async () => {
          await sendBreak(ms, { silent: true });
          await send(frame, { silent: true });
        }),
    },
    { slots: dmx.slots, hz: dmx.hz, breakMs: dmx.breakMs },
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
  if (sender) sender.opts = { slots: dmx.slots, hz: dmx.hz, breakMs: dmx.breakMs };
}

// Sending cannot outlive the connection.
$effect.root(() => {
  $effect(() => {
    if (app.port.status !== 'connected' && dmx.running) void stopDmx();
  });
});

// ---- persistence of the scene -------------------------------------------------------------------

const KEY = 'dmxScene';
let started = false;
export async function startDmxPersistence(): Promise<void> {
  if (started) return;
  started = true;
  try {
    const s = await getSetting<{
      slots?: number;
      hz?: number;
      breakMs?: number;
      values?: number[];
    }>(getDb(), KEY);
    if (s) {
      if (Number.isInteger(s.slots) && s.slots! >= 1 && s.slots! <= DMX_CHANNELS)
        dmx.slots = s.slots!;
      if (Number.isFinite(s.hz) && s.hz! > 0) dmx.hz = s.hz!;
      if (Number.isFinite(s.breakMs) && s.breakMs! > 0) dmx.breakMs = s.breakMs!;
      if (Array.isArray(s.values))
        s.values
          .slice(0, DMX_CHANNELS)
          .forEach((v, i) => (values[i] = Math.max(0, Math.min(255, Math.round(Number(v) || 0)))));
      touch();
    }
  } catch {
    /* storage unavailable */
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  $effect.root(() => {
    $effect(() => {
      void dmx.version;
      const scene = {
        slots: dmx.slots,
        hz: dmx.hz,
        breakMs: dmx.breakMs,
        values: Array.from(values),
      };
      clearTimeout(timer);
      timer = setTimeout(() => setSetting(getDb(), KEY, scene).catch(() => {}), 600);
    });
  });
}
