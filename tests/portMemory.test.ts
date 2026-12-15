import { describe, expect, it } from 'vitest';
import { loadLastPort, matchPort, saveLastPort } from '../src/transport/portMemory';
import type { KeyValueStorage } from '../src/app/uiSettings';
import { FakeSerialPort, asSerialPort } from './helpers/fakeSerialPort';

const mem = (): KeyValueStorage => {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) };
};

describe('port memory', () => {
  it('round-trips USB ids', () => {
    const s = mem();
    expect(loadLastPort(s)).toBeNull();
    saveLastPort({ usbVendorId: 0x0403, usbProductId: 0x6001 }, s);
    expect(loadLastPort(s)).toEqual({ usbVendorId: 0x0403, usbProductId: 0x6001 });
  });

  it('ignores corrupt data', () => {
    const s = mem();
    s.setItem('rs485kit.lastPort.v1', '{oops');
    expect(loadLastPort(s)).toBeNull();
    s.setItem('rs485kit.lastPort.v1', '"str"');
    expect(loadLastPort(s)).toBeNull();
  });

  it('matches the granted port with the remembered ids', () => {
    const a = asSerialPort(new FakeSerialPort({ usbVendorId: 1, usbProductId: 2 }));
    const b = asSerialPort(new FakeSerialPort({ usbVendorId: 0x403, usbProductId: 0x6001 }));
    expect(matchPort([a, b], { usbVendorId: 0x403, usbProductId: 0x6001 })).toBe(b);
    expect(matchPort([a], { usbVendorId: 0x403, usbProductId: 0x6001 })).toBeNull();
    expect(matchPort([a, b], null)).toBeNull();
  });
});
