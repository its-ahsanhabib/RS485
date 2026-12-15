import { app } from '../../app/state.svelte';
import { lockReadOnly, onBusEvent } from '../../app/connection';
import { getDb, getSetting, setSetting } from '../../store/db';
import { appendCaptureFrames, deleteCaptures, loadCapture, saveCapture } from '../../store/repo';
import { DEFAULT_MIN_GAP_MS, DEFAULT_SLACK_MS, gapThresholdMs } from '../../framing/gapFramer';
import { newId } from '../../util/id';
import { parseHex } from '../../util/hex';
import { Emitter } from '../../util/emitter';
import { throttled } from '../../util/throttle';
import { toast } from '../../ui/toasts.svelte';
import { pollRun, stopPolling } from '../poller/poller.svelte';
import { simUi, stopSimulator } from '../simulator/simulator.svelte';
import { dmx, stopDmx } from '../dmx/dmx.svelte';
import { FrameStore, NO_FILTER } from './frameStore';
import { SnifferPipeline, type SniffFrame } from './pipeline';
import { analyzeCapture } from './replayCapture';
import {
  getSnifferProtocol,
  modbusRtuSniffer,
  snifferProtocolForCapture,
  type SnifferProtocol,
} from './snifferProtocols';
import { CaptureRecorder, toCaptureFrame } from './recorder';

export interface Counters {
  frames: number;
  bytes: number;
  requests: number;
  responses: number;
  exceptions: number;
  /** Responses with no request seen. */
  orphans: number;
  /** Frames whose CRC failed (kept in the table). */
  crcBad: number;
  /** Frames cut out of a chunk that held several. */
  split: number;
  /** Frames put back together from fragments. */
  joined: number;
}
const newCounters = (): Counters => ({
  frames: 0,
  bytes: 0,
  requests: 0,
  responses: 0,
  exceptions: 0,
  orphans: 0,
  crcBad: 0,
  split: 0,
  joined: 0,
});

export const sniff = $state({
  running: false,
  recording: true,
  /** Which protocol the sniffer understands (a key of the sniffer protocol registry). */
  protocolId: 'modbus-rtu',
  minGapMs: DEFAULT_MIN_GAP_MS,
  slackMs: DEFAULT_SLACK_MS,
  /** Bumped (≤ 30 fps) whenever the table should redraw. */
  version: 0,
  counters: newCounters(),
  error: null as string | null,
  filter: { ...NO_FILTER },
  selectedN: null as number | null,
  autoscroll: true,
  recordedFrames: 0,
  /** The capture written by the last session. */
  lastCapture: null as { id: string; name: string; frames: number } | null,
  /** A saved capture shown in the table instead of live traffic. */
  viewing: null as { id: string; name: string; truncated: boolean; protocolId: string } | null,
  loading: false,
});

/** Every frame as it is produced (for the plot mode). `tAbs` is in the `performance.now()` domain. */
export const sniffFrames = new Emitter<{
  frame: SniffFrame;
  fields: Record<string, unknown> | null;
  tAbs: number;
}>();
let sniffT0 = 0;

let store = new FrameStore();
export const getStore = (): FrameStore => store;

let c = newCounters();
let pipeline: SnifferPipeline | null = null;
let recorder: CaptureRecorder | null = null;
let captureId: string | null = null;
let captureName = '';
let unsubscribe: (() => void) | null = null;
let release: (() => void) | null = null;

const refresh = throttled(() => {
  sniff.counters = { ...c };
  sniff.version++;
}, 33);

/** The protocol in effect: the one a viewed capture was recorded with, otherwise the selected one. */
export function activeProtocol(): SnifferProtocol {
  const id = sniff.viewing?.protocolId ?? sniff.protocolId;
  return getSnifferProtocol(id) ?? modbusRtuSniffer;
}

/** The silence (ms) that currently separates frames, for display. */
export const currentGapMs = (): number => gapThresholdMs(app.bus, sniff.minGapMs, sniff.slackMs);

function count(f: SniffFrame): void {
  c.frames++;
  c.bytes += f.len;
  if (!f.crcOk) c.crcBad++;
  if (f.kind === 'request') c.requests++;
  else if (f.kind === 'response') c.responses++;
  else if (f.kind === 'exception') c.exceptions++;
  if (f.orphan) c.orphans++;
  if (f.split) c.split++;
  if (f.joined) c.joined++;
}

const stamp = (d = new Date()) => {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

function resetView(): void {
  store = new FrameStore();
  store.setFilter($state.snapshot(sniff.filter));
  c = newCounters();
  sniff.selectedN = null;
  sniff.counters = newCounters();
  sniff.version++;
}

/** Returns an error message, or null when sniffing started. */
export async function startSniffing(): Promise<string | null> {
  if (sniff.running) return null;
  if (app.port.status !== 'connected')
    return 'Connect a port or open the Demo bus traffic port first';
  if (pollRun.running) {
    await stopPolling();
    toast('info', 'Polling was stopped: the sniffer is passive and the bus is now read-only.');
  }
  if (simUi.running) {
    stopSimulator();
    toast(
      'info',
      'The simulator was stopped: the sniffer is passive and the bus is now read-only.',
    );
  }
  if (dmx.running) {
    await stopDmx();
    toast('info', 'DMX sending was stopped: the sniffer is passive and the bus is now read-only.');
  }
  // From here on nothing in the app can transmit.
  release = lockReadOnly('Sniffer');
  sniff.viewing = null;
  sniff.error = null;
  sniff.recordedFrames = 0;
  sniff.lastCapture = null;
  resetView();

  const t0 = performance.now();
  sniffT0 = t0;
  const bus = { ...app.bus };
  let rec: CaptureRecorder | null = null;
  if (sniff.recording) {
    captureId = newId();
    captureName = `Sniff ${stamp()}`;
    try {
      const db = getDb();
      const id = captureId;
      // eslint-disable-next-line svelte/prefer-svelte-reactivity -- a timestamp, not reactive state
      const startedAt = new Date(performance.timeOrigin + t0).toISOString();
      await saveCapture(db, {
        id,
        name: captureName,
        bus,
        startedAt,
        frames: [],
      });
      rec = new CaptureRecorder({
        write: (frames) => appendCaptureFrames(db, id, frames),
        onError: (e) => {
          sniff.error = `Recording stopped: ${e.message}`;
          toast('error', sniff.error);
        },
      });
    } catch (e) {
      toast(
        'error',
        `Recording is unavailable (${e instanceof Error ? e.message : String(e)}). Sniffing without recording.`,
      );
      captureId = null;
    }
  }
  recorder = rec;

  const protocol = getSnifferProtocol(sniff.protocolId) ?? modbusRtuSniffer;
  pipeline = new SnifferPipeline({
    protocol,
    bus,
    minGapMs: sniff.minGapMs,
    slackMs: sniff.slackMs,
    t0,
    onFrame: (f, decoded) => {
      store.add(f);
      count(f);
      recorder?.add(toCaptureFrame(f, decoded, protocol.captureProtocolId));
      sniffFrames.emit({ frame: f, fields: decoded, tAbs: sniffT0 + f.t });
      sniff.recordedFrames = recorder?.count ?? 0;
      refresh.trigger();
    },
  });
  unsubscribe = onBusEvent((e) => {
    if (e.dir === 'rx') pipeline?.push(e.bytes, e.t);
  });
  sniff.running = true;
  return null;
}

export async function stopSniffing(): Promise<void> {
  if (!sniff.running) return;
  unsubscribe?.();
  unsubscribe = null;
  pipeline?.flush();
  pipeline = null;
  sniff.running = false;
  try {
    await recorder?.flush();
  } catch {
    /* reported through onError */
  }
  release?.();
  release = null;
  if (recorder && captureId) {
    const n = recorder.count;
    if (n === 0) {
      await deleteCaptures(getDb(), [captureId]).catch(() => {});
      toast('info', 'Sniffer stopped. No frames were captured, so nothing was saved.');
    } else {
      sniff.lastCapture = { id: captureId, name: captureName, frames: n };
      toast(
        'success',
        `Saved capture "${captureName}" (${n.toLocaleString()} frames) to the Library.`,
      );
    }
  }
  recorder = null;
  captureId = null;
  sniff.counters = { ...c };
  sniff.version++;
}

export function clearTable(): void {
  store.clear();
  sniff.selectedN = null;
  sniff.version++;
}

export function setGap(minGapMs: number, slackMs: number): void {
  sniff.minGapMs = minGapMs;
  sniff.slackMs = slackMs;
  pipeline?.setOptions({ minGapMs, slackMs });
}

// ---- viewing a saved capture (works offline, no port needed) ------------------------------------

const VIEW_LIMIT = 200_000;

export async function viewCapture(id: string): Promise<void> {
  if (sniff.running || sniff.loading) return;
  sniff.loading = true;
  try {
    const cap = await loadCapture(getDb(), id);
    if (!cap) throw new Error('Capture not found');
    const frames = cap.frames.length > VIEW_LIMIT ? cap.frames.slice(-VIEW_LIMIT) : cap.frames;
    const offset = cap.frames.length - frames.length;
    store = new FrameStore(Math.max(1000, frames.length));
    store.setFilter($state.snapshot(sniff.filter));
    c = newCounters();
    // Only frames that are still in view are numbered from 0; pairing refers to numbers in the view.
    const protocol = snifferProtocolForCapture(frames[0]?.protocol) ?? modbusRtuSniffer;
    const analyzed = analyzeCapture(frames, protocol);
    for (let i = 0; i < analyzed.length; i++) {
      const { frame } = analyzed[i]!;
      store.add(frame);
      count(frame);
      if (i % 5000 === 4999) await new Promise((r) => setTimeout(r)); // keep the page responsive
    }
    sniff.viewing = { id, name: cap.name, truncated: offset > 0, protocolId: protocol.id };
    sniff.selectedN = null;
    sniff.counters = { ...c };
    sniff.version++;
  } catch (e) {
    toast('error', `Could not open the capture: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    sniff.loading = false;
  }
}

export function backToLive(): void {
  if (sniff.running) return;
  sniff.viewing = null;
  resetView();
}

// ---- keep the table's filter in step with the form, and stop when the port goes away ------------

$effect.root(() => {
  $effect(() => {
    const f = $state.snapshot(sniff.filter);
    store.setFilter(f);
    sniff.version++;
  });
  $effect(() => {
    if (sniff.running && app.port.status !== 'connected') void stopSniffing();
  });
});

// ---- inspector helper -----------------------------------------------------------------------------

export function inspectFrame(f: SniffFrame) {
  const bytes = parseHex(f.hex).bytes;
  const reqFrame = f.pairN !== null ? store.getBySeq(f.pairN) : undefined;
  const reqBytes = reqFrame ? parseHex(reqFrame.hex).bytes : null;
  const proto = activeProtocol();
  const parsed = proto.inspect?.(bytes, f.kind, reqBytes) ?? null;
  const reqParsed = reqBytes ? (proto.inspect?.(reqBytes, 'request', null) ?? null) : null;
  return { bytes, parsed, reqFrame, reqParsed };
}

// ---- persistence of the gap settings ---------------------------------------------------------------

const KEY = 'snifferSettings';
let started = false;
export async function startSnifferPersistence(): Promise<void> {
  if (started) return;
  started = true;
  try {
    const s = await getSetting<{
      minGapMs?: number;
      slackMs?: number;
      recording?: boolean;
      protocolId?: string;
    }>(getDb(), KEY);
    if (s) {
      if (Number.isFinite(s.minGapMs) && s.minGapMs! >= 0) sniff.minGapMs = s.minGapMs!;
      if (Number.isFinite(s.slackMs) && s.slackMs! >= 0) sniff.slackMs = s.slackMs!;
      if (typeof s.recording === 'boolean') sniff.recording = s.recording;
      if (typeof s.protocolId === 'string' && getSnifferProtocol(s.protocolId))
        sniff.protocolId = s.protocolId;
    }
  } catch {
    /* storage unavailable */
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  $effect.root(() => {
    $effect(() => {
      const v = {
        minGapMs: sniff.minGapMs,
        slackMs: sniff.slackMs,
        recording: sniff.recording,
        protocolId: sniff.protocolId,
      };
      clearTimeout(timer);
      timer = setTimeout(() => setSetting(getDb(), KEY, v).catch(() => {}), 500);
    });
  });
}
