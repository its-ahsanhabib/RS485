import { app } from './state.svelte';
import { sendDmxPacket } from '../modes/dmx/breakMethods';
import { DMX_BUS, type BreakMethod } from '../protocols/dmx';
import { Emitter } from '../util/emitter';
import { MockTransport, type MockMode } from '../transport/mock';
import {
  SerialTransport,
  getKnownPorts,
  portLabel,
  requestPort,
  type UsbFilter,
} from '../transport/serial';
import { WebSocketTransport } from '../transport/webSocket';
import type { Transport } from '../transport/transport';
import { busLabel } from '../transport/types';
import { loadLastPort, matchPort, saveLastPort } from '../transport/portMemory';

/** Something that crossed the wire. `tx` is stamped just before the write, `rx` when read. */
export interface BusEvent {
  dir: 'tx' | 'rx';
  bytes: Uint8Array;
  t: number;
}
export interface BusNotice {
  level: 'info' | 'error';
  text: string;
  t: number;
}

const events = new Emitter<BusEvent>();
/** Recoverable line errors (`BreakError`, framing, parity, overrun) as Web Serial reports them. */
const lineErrors = new Emitter<{ name: string; message: string; t: number }>();
const notices = new Emitter<BusNotice>();
export const onBusEvent = (cb: (e: BusEvent) => void) => events.on(cb);
export const onLineError = (cb: (e: { name: string; message: string; t: number }) => void) =>
  lineErrors.on(cb);
export const onNotice = (cb: (n: BusNotice) => void) => notices.on(cb);

let transport: Transport | null = null;
let teardown: Array<() => void> = [];
/** Every transmit path in the app goes through this chain: one write at a time. */
let writeChain: Promise<unknown> = Promise.resolve();
let readOnlyOwner: string | null = null;
let rememberedPort: SerialPort | null = null;

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const notify = (level: BusNotice['level'], text: string) =>
  notices.emit({ level, text, t: performance.now() });

export function getTransport(): Transport | null {
  return transport;
}

export interface LinkKind {
  modbusTcp?: boolean;
  bacnetIp?: boolean;
}

async function attach(next: Transport, opts: LinkKind = {}): Promise<boolean> {
  if (transport) await disconnect();
  app.port.status = 'connecting';
  app.port.error = null;
  try {
    await next.open({ ...app.bus });
  } catch (e) {
    app.port.status = 'error';
    app.port.error = msg(e);
    notify('error', `Could not open ${next.label}: ${msg(e)}`);
    return false;
  }
  transport = next;
  teardown = [
    next.onData((c) => events.emit({ dir: 'rx', bytes: c.bytes, t: c.t })),
    next.onError((e) => {
      lineErrors.emit({ name: e.name, message: e.message, t: performance.now() });
      // A BREAK is normal on a DMX line: don't toast it while something is listening for it
      if (e.name === 'BreakError' && lineErrors.size > 0) return;
      notify('error', `Line error: ${e.message}`);
    }),
    next.onClose((info) => {
      if (transport !== next) return;
      cleanup();
      if (info.reason === 'closed') {
        app.port.status = 'disconnected';
        notify('info', 'Disconnected');
      } else {
        app.port.status = 'error';
        app.port.error = info.error?.message ?? 'Connection lost';
        notify('error', `Connection lost: ${app.port.error}`);
      }
      void refreshKnownPorts();
    }),
  ];
  app.port.status = 'connected';
  app.port.kind = next.kind;
  app.port.modbusTcp = opts.modbusTcp === true;
  app.port.bacnetIp = opts.bacnetIp === true;
  app.port.label = next.label;
  notify(
    'info',
    next.kind === 'ws'
      ? `Connected to ${next.label}`
      : `Connected to ${next.label} at ${busLabel(app.bus)}`,
  );
  return true;
}

function cleanup(): void {
  for (const off of teardown) off();
  teardown = [];
  transport = null;
  app.port.kind = null;
  app.port.label = null;
  app.port.modbusTcp = false;
  app.port.bacnetIp = false;
}

/** Pick a port with the browser dialog (or use `port`) and open it. */
export async function connectSerial(
  port?: SerialPort,
  filters: UsbFilter[] = [],
): Promise<boolean> {
  try {
    const chosen = port ?? (await requestPort(filters));
    if (!chosen) return false; // user cancelled the picker
    const ok = await attach(new SerialTransport(chosen));
    if (ok) saveLastPort(chosen.getInfo());
    return ok;
  } catch (e) {
    app.port.status = 'error';
    app.port.error = msg(e);
    notify('error', msg(e));
    return false;
  }
}

/** Reopen the previously used port without showing the picker. */
export async function reconnectLast(): Promise<boolean> {
  if (!rememberedPort) return false;
  return connectSerial(rememberedPort);
}

/** Open a network link through the local bridge (`tools/bridge`). */
export function connectNetwork(url: string, opts: LinkKind = {}): Promise<boolean> {
  return attach(new WebSocketTransport(url.trim()), opts);
}

export function connectDemo(mode: MockMode): Promise<boolean> {
  return attach(new MockTransport({ mode }), {
    modbusTcp: mode === 'modbus-tcp',
    bacnetIp: mode === 'bacnet-ip',
  });
}

export async function disconnect(): Promise<void> {
  const t = transport;
  if (!t) return;
  try {
    await t.close();
  } catch (e) {
    notify('error', `Error while closing: ${msg(e)}`);
  }
  if (transport === t) {
    // close() normally fires onClose; make sure the UI never gets stuck if it didn't.
    cleanup();
    app.port.status = 'disconnected';
  }
}

/** Look for a granted port that matches the last one used, so the UI can offer "Reconnect". */
export async function refreshKnownPorts(): Promise<void> {
  try {
    rememberedPort = matchPort(await getKnownPorts(), loadLastPort());
    app.port.remembered = rememberedPort ? portLabel(rememberedPort) : null;
  } catch {
    rememberedPort = null;
    app.port.remembered = null;
  }
}

let watching = false;
export function watchSerialDevices(): void {
  if (watching) return;
  watching = true;
  void refreshKnownPorts();
  const serial = (globalThis.navigator as Navigator | undefined)?.serial;
  serial?.addEventListener('connect', () => void refreshKnownPorts());
  serial?.addEventListener('disconnect', () => void refreshKnownPorts());
}

/**
 * Forbid all transmission while `owner` holds the lock (the sniffer is strictly passive).
 * Returns the release function.
 */
export function lockReadOnly(owner: string): () => void {
  readOnlyOwner = owner;
  app.port.readOnlyBy = owner;
  return () => {
    if (readOnlyOwner === owner) {
      readOnlyOwner = null;
      app.port.readOnlyBy = null;
    }
  };
}

function queued<T>(fn: (t: Transport) => Promise<T>): Promise<T> {
  const run = async () => {
    if (readOnlyOwner !== null) throw new Error(`Port is read-only (${readOnlyOwner} is active)`);
    const t = transport;
    if (!t || !t.isOpen) throw new Error('Not connected');
    return fn(t);
  };
  const p = writeChain.then(run);
  writeChain = p.catch(() => undefined);
  return p;
}

/** Transmit bytes. Calls are serialised; rejects when disconnected or read-only. */
export function send(bytes: Uint8Array, opts: { silent?: boolean } = {}): Promise<void> {
  return queued(async (t) => {
    // `silent` skips the log line: a DMX universe at 30 packets a second would bury everything else
    if (!opts.silent) events.emit({ dir: 'tx', bytes: bytes.slice(), t: performance.now() });
    try {
      await t.write(bytes);
    } catch (e) {
      notify('error', `Write failed: ${msg(e)}`);
      throw e;
    }
  });
}

export function sendBreak(ms: number, opts: { silent?: boolean } = {}): Promise<void> {
  return queued(async (t) => {
    if (!opts.silent) notify('info', `BREAK ${ms} ms`);
    await t.setBreak(ms);
  });
}

/** One DMX packet with its BREAK, by either method, as one unit on the write queue. */
export function sendDmxPacketNow(
  method: BreakMethod,
  breakMs: number,
  frame: Uint8Array,
): Promise<void> {
  return queued(async (t) => {
    try {
      await sendDmxPacket(t, method, breakMs, frame, { ...DMX_BUS });
    } catch (e) {
      notify('error', `DMX packet failed: ${msg(e)}`);
      throw e;
    }
  });
}
