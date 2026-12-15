/** 8-bit modular sum. */
export function sum8(data: Uint8Array): number {
  let s = 0;
  for (let i = 0; i < data.length; i++) s = (s + data[i]!) & 0xff;
  return s;
}

/** 8-bit XOR of all bytes. */
export function xor8(data: Uint8Array): number {
  let x = 0;
  for (let i = 0; i < data.length; i++) x ^= data[i]!;
  return x;
}

/** CRC-8 (poly 0x07, init 0x00, no reflection, no final XOR). ("123456789" → 0xF4) */
export function crc8(data: Uint8Array, init = 0x00, poly = 0x07): number {
  let crc = init & 0xff;
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i]!;
    for (let k = 0; k < 8; k++) crc = crc & 0x80 ? ((crc << 1) ^ poly) & 0xff : (crc << 1) & 0xff;
  }
  return crc;
}
