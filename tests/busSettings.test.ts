import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BUS,
  bitsPerChar,
  busLabel,
  charTimeMs,
  normalizeBusSettings,
} from '../src/transport/types';

describe('normalizeBusSettings', () => {
  it('returns defaults for garbage input', () => {
    expect(normalizeBusSettings(undefined)).toEqual(DEFAULT_BUS);
    expect(normalizeBusSettings('nope')).toEqual(DEFAULT_BUS);
    expect(
      normalizeBusSettings({ baudRate: -1, dataBits: 9, parity: 'mark', stopBits: 3 }),
    ).toEqual(DEFAULT_BUS);
  });

  it('keeps valid values, including a custom baud', () => {
    const bus = { baudRate: 250000, dataBits: 7, parity: 'even', stopBits: 2, interFrameMs: 4 };
    expect(normalizeBusSettings(bus)).toEqual(bus);
  });

  it('rejects a non-integer baud and a negative inter-frame time', () => {
    const r = normalizeBusSettings({ baudRate: 9600.5, interFrameMs: -2 });
    expect(r.baudRate).toBe(9600);
    expect(r.interFrameMs).toBeNull();
  });
});

describe('character timing', () => {
  it('8N1 is 10 bits, 8E1 is 11 bits, 8N2 is 11 bits', () => {
    expect(bitsPerChar({ ...DEFAULT_BUS })).toBe(10);
    expect(bitsPerChar({ ...DEFAULT_BUS, parity: 'even' })).toBe(11);
    expect(bitsPerChar({ ...DEFAULT_BUS, stopBits: 2 })).toBe(11);
  });

  it('9600 8N1 char time is ~1.0417 ms', () => {
    expect(charTimeMs({ ...DEFAULT_BUS })).toBeCloseTo(1.0417, 4);
  });

  it('formats a short label', () => {
    expect(busLabel({ ...DEFAULT_BUS })).toBe('9600 8N1');
    expect(busLabel({ ...DEFAULT_BUS, baudRate: 19200, parity: 'even' })).toBe('19200 8E1');
  });
});
