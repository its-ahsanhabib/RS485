import { describe, expect, it } from 'vitest';
import { concatBytes, encodeAscii, formatHex, parseHex, toAscii } from '../src/util/hex';

const parsed = (s: string) => formatHex(parseHex(s).bytes);

describe('parseHex', () => {
  it('accepts the documented forms', () => {
    expect(parsed('01 03')).toBe('01 03');
    expect(parsed('0x01,0x03')).toBe('01 03');
    expect(parsed('0103')).toBe('01 03');
    expect(parsed('01:03')).toBe('01 03');
    expect(parsed('01-03')).toBe('01 03');
    expect(parsed('\\x01\\x03')).toBe('01 03');
    expect(parsed('  01\n03\t0a ')).toBe('01 03 0A');
    expect(parsed('0x0103')).toBe('01 03');
    expect(parsed('01 03 00 00 00 0A C5 CD')).toBe('01 03 00 00 00 0A C5 CD');
  });

  it('is case-insensitive and allows single-digit bytes', () => {
    expect(parsed('aB cD')).toBe('AB CD');
    expect(parsed('0X1, 3, f')).toBe('01 03 0F');
  });

  it('treats empty input as valid and empty', () => {
    expect(parseHex('')).toEqual({ bytes: new Uint8Array(0), error: null });
    expect(parseHex('  , ; ').error).toBeNull();
  });

  it('reports the offending token', () => {
    expect(parseHex('01 zz').error).toMatch(/zz/);
    expect(parseHex('01 103').error).toMatch(/Odd number.*103/);
    expect(parseHex('0x').error).toMatch(/Invalid/);
    expect(parseHex('01 03').error).toBeNull();
  });

  it('returns no bytes alongside an error', () => {
    expect(parseHex('01 xx').bytes.length).toBe(0);
  });
});

describe('formatHex', () => {
  it('upper-cases and pads', () => {
    expect(formatHex(Uint8Array.of(0, 1, 0xab, 0xff))).toBe('00 01 AB FF');
    expect(formatHex(Uint8Array.of(1, 2), '')).toBe('0102');
    expect(formatHex(new Uint8Array(0))).toBe('');
  });
});

describe('encodeAscii', () => {
  it('encodes plain text', () => {
    expect(formatHex(encodeAscii('AT').bytes)).toBe('41 54');
  });
  it('handles escapes', () => {
    expect(formatHex(encodeAscii('A\\r\\n\\t\\0\\\\\\x7F').bytes)).toBe('41 0D 0A 09 00 5C 7F');
  });
  it('encodes non-ASCII as UTF-8', () => {
    expect(formatHex(encodeAscii('é').bytes)).toBe('C3 A9');
  });
  it('rejects bad escapes without throwing', () => {
    expect(encodeAscii('abc\\').error).toMatch(/backslash/);
    expect(encodeAscii('\\q').error).toMatch(/Unknown escape/);
    expect(encodeAscii('\\xZ1').error).toMatch(/Bad \\x/);
    expect(encodeAscii('\\x4').error).toMatch(/Bad \\x/);
  });
});

describe('toAscii / concatBytes', () => {
  it('replaces non-printables with dots', () => {
    expect(toAscii(Uint8Array.of(0x41, 0x0d, 0x7f, 0x20, 0x7e))).toBe('A.. ~');
  });
  it('concatenates', () => {
    expect(formatHex(concatBytes(Uint8Array.of(1), new Uint8Array(0), Uint8Array.of(2, 3)))).toBe(
      '01 02 03',
    );
  });
});
