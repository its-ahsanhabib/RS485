import { describe, expect, it } from 'vitest';
import {
  appendChecksum,
  crc16Modbus,
  crc16ModbusBytes,
  hasValidCrc16Modbus,
  lrc,
  sum8,
  xor8,
} from '../src/crc';
import { formatHex, parseHex } from '../src/util/hex';

const h = (s: string) => parseHex(s).bytes;

describe('crc16Modbus', () => {
  it('01 03 00 00 00 0A -> C5 CD (low byte first)', () => {
    expect(formatHex(crc16ModbusBytes(h('01 03 00 00 00 0A')))).toBe('C5 CD');
    expect(crc16Modbus(h('01 03 00 00 00 0A'))).toBe(0xcdc5);
  });

  it('matches published vectors', () => {
    expect(crc16Modbus(new TextEncoder().encode('123456789'))).toBe(0x4b37); // CRC catalogue check value
    expect(formatHex(crc16ModbusBytes(h('11 03 00 6B 00 03')))).toBe('76 87'); // Modbus guide example
    expect(formatHex(crc16ModbusBytes(h('01 03 00 00 00 01')))).toBe('84 0A');
    expect(formatHex(crc16ModbusBytes(h('01 04 00 00 00 02')))).toBe('71 CB');
  });

  it('empty input gives the init value', () => {
    expect(crc16Modbus(new Uint8Array(0))).toBe(0xffff);
  });

  it('validates complete frames and rejects corrupted or short ones', () => {
    expect(hasValidCrc16Modbus(h('01 03 00 00 00 0A C5 CD'))).toBe(true);
    expect(hasValidCrc16Modbus(h('01 03 00 00 00 0A C5 CE'))).toBe(false);
    expect(hasValidCrc16Modbus(h('01 03 00 01 00 0A C5 CD'))).toBe(false);
    expect(hasValidCrc16Modbus(h('01 03'))).toBe(false);
    expect(hasValidCrc16Modbus(new Uint8Array(0))).toBe(false);
  });

  it('CRC over a frame including its own CRC is zero', () => {
    expect(crc16Modbus(h('01 03 00 00 00 0A C5 CD'))).toBe(0);
  });
});

describe('lrc', () => {
  it('matches Modbus ASCII examples', () => {
    expect(lrc(h('01 03 00 00 00 01'))).toBe(0xfb);
    expect(lrc(h('11 03 00 6B 00 03'))).toBe(0x7e);
  });
  it('sum of data plus LRC is 0 mod 256', () => {
    const d = h('01 03 00 00 00 0A');
    expect((d.reduce((a, b) => a + b, 0) + lrc(d)) & 0xff).toBe(0);
  });
  it('empty input is 0', () => expect(lrc(new Uint8Array(0))).toBe(0));
});

describe('checksum8', () => {
  it('sum8 wraps at 256', () => {
    expect(sum8(h('FF 02'))).toBe(0x01);
    expect(sum8(h('01 02 03'))).toBe(6);
  });
  it('xor8', () => {
    expect(xor8(h('FF 0F F0'))).toBe(0x00);
    expect(xor8(h('01 02 04'))).toBe(7);
  });
});

describe('appendChecksum', () => {
  const d = h('01 03 00 00 00 0A');
  it('none returns an equal copy', () => {
    const r = appendChecksum(d, 'none');
    expect(r).toEqual(d);
    expect(r).not.toBe(d);
  });
  it('crc16-modbus appends 2 bytes', () => {
    expect(formatHex(appendChecksum(d, 'crc16-modbus'))).toBe('01 03 00 00 00 0A C5 CD');
  });
  it('lrc appends 1 byte', () => {
    expect(formatHex(appendChecksum(d, 'lrc'))).toBe('01 03 00 00 00 0A F2');
  });
});
