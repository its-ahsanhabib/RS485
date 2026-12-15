export type Parity = 'none' | 'even' | 'odd';
export type DataBits = 7 | 8;
export type StopBits = 1 | 2;

/** Serial line settings shared by every mode. Mirrors the `bus` object of the rs485kit/1 format. */
export interface BusSettings {
  baudRate: number;
  dataBits: DataBits;
  parity: Parity;
  stopBits: StopBits;
  /** Override for the inter-frame silence in ms. `null` means "derive from baud rate". */
  interFrameMs: number | null;
}

/**
 * Common rates, including 250000 (DMX512) and the PROFIBUS ones (93.75k, 187.5k, 500k, 1.5M, 3M, 6M,
 * 12M). Whether a rate works depends on the adapter and its driver; opening the port reports it if not.
 */
export const BAUD_PRESETS: readonly number[] = [
  300, 600, 1200, 2400, 4800, 9600, 14400, 19200, 38400, 45450, 57600, 93750, 115200, 187500,
  230400, 250000, 460800, 500000, 921600, 1500000, 3000000, 6000000, 12000000,
];

export const MIN_BAUD = 50;
export const MAX_BAUD = 12_000_000;

export const DEFAULT_BUS: Readonly<BusSettings> = Object.freeze({
  baudRate: 9600,
  dataBits: 8,
  parity: 'none',
  stopBits: 1,
  interFrameMs: null,
});

/**
 * Coerce arbitrary input (e.g. from localStorage or an import) into valid bus settings.
 * Never throws; invalid fields fall back to defaults.
 */
export function normalizeBusSettings(input: unknown): BusSettings {
  const o = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  const baud = Number(o.baudRate);
  const ifm = o.interFrameMs;
  return {
    baudRate:
      Number.isInteger(baud) && baud >= MIN_BAUD && baud <= MAX_BAUD ? baud : DEFAULT_BUS.baudRate,
    dataBits: o.dataBits === 7 || o.dataBits === 8 ? o.dataBits : DEFAULT_BUS.dataBits,
    parity: o.parity === 'even' || o.parity === 'odd' || o.parity === 'none' ? o.parity : 'none',
    stopBits: o.stopBits === 1 || o.stopBits === 2 ? o.stopBits : DEFAULT_BUS.stopBits,
    interFrameMs: typeof ifm === 'number' && Number.isFinite(ifm) && ifm >= 0 ? ifm : null,
  };
}

/** Bits on the wire per character: start + data + parity + stop. */
export function bitsPerChar(bus: BusSettings): number {
  return 1 + bus.dataBits + (bus.parity === 'none' ? 0 : 1) + bus.stopBits;
}

/** Duration of one character in milliseconds. */
export function charTimeMs(bus: BusSettings): number {
  return (bitsPerChar(bus) / bus.baudRate) * 1000;
}

/** Short label such as "9600 8N1". */
export function busLabel(bus: BusSettings): string {
  const p = bus.parity === 'none' ? 'N' : bus.parity === 'even' ? 'E' : 'O';
  return `${bus.baudRate} ${bus.dataBits}${p}${bus.stopBits}`;
}
