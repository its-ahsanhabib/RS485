import { describe, expect, it } from 'vitest';
import {
  bacnetDataCrc,
  bacnetDataCrcBytes,
  bacnetDataCrcRegister,
  bacnetHeaderCrc,
  bacnetHeaderCrcRegister,
  crc16Dnp,
  crc16DnpBytes,
  crc16DnpRegister,
  hasValidBacnetDataCrc,
  hasValidBacnetHeaderCrc,
  hasValidCrc16Dnp,
  profibusFcs,
  sum8,
} from '../src/crc';
import { formatHex, parseHex } from '../src/util/hex';

const hex = (s: string) => parseHex(s).bytes;
const ascii = new TextEncoder().encode('123456789');

// Independent, deliberately slow bit-by-bit references (not table or shift-xor tricks).
function reflectedCrc16(data: Uint8Array, poly: number, init: number): number {
  let crc = init;
  for (const b of data) {
    crc ^= b;
    for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ poly : crc >>> 1;
  }
  return crc & 0xffff;
}
function reflectedCrc8(data: Uint8Array, poly: number, init: number): number {
  let crc = init;
  for (const b of data) {
    crc ^= b;
    for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ poly : crc >>> 1;
  }
  return crc & 0xff;
}
const randomBytes = (seed: number, n: number) => {
  let s = seed;
  return Uint8Array.from(
    { length: n },
    () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) >> 8) & 0xff,
  );
};

describe('CRC-16/DNP (reveng catalogue: poly 0x3D65 refin refout init 0 xorout 0xFFFF check 0xEA82 residue 0x66C5)', () => {
  it('check value for "123456789"', () => {
    expect(crc16Dnp(ascii)).toBe(0xea82);
    expect(crc16DnpRegister(ascii) ^ 0xffff).toBe(0xea82);
  });
  it('a message followed by its CRC (low byte first) leaves the catalogue residue', () => {
    for (let n = 0; n < 60; n++) {
      const msg = randomBytes(n + 1, n);
      const framed = Uint8Array.from([...msg, ...crc16DnpBytes(msg)]);
      expect(crc16DnpRegister(framed), `len ${n}`).toBe(0x66c5);
      expect(hasValidCrc16Dnp(framed)).toBe(true);
    }
    const w = Uint8Array.from([...ascii, ...crc16DnpBytes(ascii)]);
    expect(hasValidCrc16Dnp(w)).toBe(true);
    w[3] = w[3]! ^ 1;
    expect(hasValidCrc16Dnp(w)).toBe(false);
  });
  it('agrees with a bit-by-bit reference (reflected poly 0xA6BC) on random data', () => {
    for (let n = 0; n < 200; n++) {
      const d = randomBytes(n + 7, n % 40);
      expect(crc16Dnp(d)).toBe(reflectedCrc16(d, 0xa6bc, 0) ^ 0xffff);
    }
  });
  it('sends the low byte first; empty input and short blocks are handled', () => {
    expect(formatHex(crc16DnpBytes(ascii))).toBe('82 EA');
    expect(crc16Dnp(new Uint8Array(0))).toBe(0xffff);
    expect(hasValidCrc16Dnp(new Uint8Array(0))).toBe(false);
    expect(hasValidCrc16Dnp(Uint8Array.of(1))).toBe(false);
  });
});

describe('BACnet MS/TP data CRC (x^16+x^12+x^5+1; same as CRC-16/IBM-SDLC: check 0x906E, residue 0xF0B8)', () => {
  it('check value: the ones complement of the register is the catalogue check 0x906E', () => {
    expect(bacnetDataCrc(ascii)).toBe(0x906e);
    expect(bacnetDataCrcRegister(ascii)).toBe(~0x906e & 0xffff);
  });
  it('data followed by its CRC (low byte first) leaves 0xF0B8', () => {
    for (let n = 0; n < 80; n++) {
      const d = randomBytes(n + 3, n);
      const framed = Uint8Array.from([...d, ...bacnetDataCrcBytes(d)]);
      expect(bacnetDataCrcRegister(framed), `len ${n}`).toBe(0xf0b8);
      expect(hasValidBacnetDataCrc(framed)).toBe(true);
    }
    const bad = Uint8Array.from([...ascii, ...bacnetDataCrcBytes(ascii)]);
    bad[0] = bad[0]! ^ 0x80;
    expect(hasValidBacnetDataCrc(bad)).toBe(false);
  });
  it('agrees with an independent reflected CRC-16/IBM-SDLC (poly 0x8408, init FFFF, xorout FFFF)', () => {
    for (let n = 0; n < 200; n++) {
      const d = randomBytes(n + 11, n % 50);
      expect(bacnetDataCrc(d)).toBe(reflectedCrc16(d, 0x8408, 0xffff) ^ 0xffff);
    }
  });
});

describe('BACnet MS/TP header CRC (x^8+x^7+1)', () => {
  it('published open-source test vector: header bytes 06 7F 02 00 1D → CRC 0x90 (bacnet_parse unit test)', () => {
    expect(bacnetHeaderCrc(hex('06 7F 02 00 1D'))).toBe(0x90);
    expect(hasValidBacnetHeaderCrc(hex('06 7F 02 00 1D 90'))).toBe(true);
    expect(hasValidBacnetHeaderCrc(hex('06 7F 02 00 1D 91'))).toBe(false);
  });
  it('a header followed by its CRC byte leaves the register at 0x55', () => {
    for (let n = 1; n < 80; n++) {
      const h = randomBytes(n + 5, 5);
      const framed = Uint8Array.from([...h, bacnetHeaderCrc(h)]);
      expect(bacnetHeaderCrcRegister(framed), `case ${n}`).toBe(0x55);
    }
  });
  it('agrees with an independent reflected 8-bit CRC (reflected poly 0x81, init FF, xorout FF)', () => {
    for (let n = 0; n < 300; n++) {
      const d = randomBytes(n + 13, n % 12);
      expect(bacnetHeaderCrc(d)).toBe(reflectedCrc8(d, 0x81, 0xff) ^ 0xff);
    }
  });
  it('detects every single-bit error in a 5-byte header', () => {
    const h = hex('06 7F 02 00 1D');
    const crc = bacnetHeaderCrc(h);
    for (let i = 0; i < 5; i++) {
      for (let b = 0; b < 8; b++) {
        const t = Uint8Array.from([...h, crc]);
        t[i] = t[i]! ^ (1 << b);
        expect(hasValidBacnetHeaderCrc(t)).toBe(false);
      }
    }
  });
});

describe('PROFIBUS FCS (arithmetic sum without carry of DA, SA, FC and the data unit)', () => {
  it('is the byte sum modulo 256', () => {
    expect(profibusFcs(hex('02 01 49'))).toBe(0x4c); // SD1 telegram 10 02 01 49 4C 16
    expect(profibusFcs(hex('FF 02'))).toBe(0x01); // wraps without carry
    expect(profibusFcs(new Uint8Array(0))).toBe(0);
    expect(profibusFcs(ascii)).toBe(sum8(ascii));
  });
});
