import type { KeyValueStorage } from '../app/uiSettings';

/** What we remember about the last port: only its USB ids, never a handle. */
export interface PortMemory {
  usbVendorId?: number;
  usbProductId?: number;
}

const KEY = 'rs485kit.lastPort.v1';

function defaultStorage(): KeyValueStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function loadLastPort(
  storage: KeyValueStorage | null = defaultStorage(),
): PortMemory | null {
  try {
    const text = storage?.getItem(KEY);
    if (!text) return null;
    const o: unknown = JSON.parse(text);
    if (!o || typeof o !== 'object') return null;
    const r = o as Record<string, unknown>;
    const num = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) ? v : undefined);
    return { usbVendorId: num(r.usbVendorId), usbProductId: num(r.usbProductId) };
  } catch {
    return null;
  }
}

export function saveLastPort(
  info: SerialPortInfo,
  storage: KeyValueStorage | null = defaultStorage(),
): void {
  try {
    const mem: PortMemory = { usbVendorId: info.usbVendorId, usbProductId: info.usbProductId };
    storage?.setItem(KEY, JSON.stringify(mem));
  } catch {
    /* non-critical */
  }
}

/** Find the granted port that matches the remembered USB ids. */
export function matchPort(ports: SerialPort[], mem: PortMemory | null): SerialPort | null {
  if (!mem) return null;
  return (
    ports.find((p) => {
      const i = p.getInfo();
      return i.usbVendorId === mem.usbVendorId && i.usbProductId === mem.usbProductId;
    }) ?? null
  );
}
