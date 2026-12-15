// CRC-16/DNP: poly 0x3D65, reflected (so the table uses 0xA6BC), init 0, final XOR 0xFFFF.
const TABLE: Uint16Array = (() => {
  const t = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xa6bc : c >>> 1;
    t[i] = c;
  }
  return t;
})();

/** The CRC register after `data`, before the final XOR. A message followed by its CRC leaves 0x66C5. */
export function crc16DnpRegister(data: Uint8Array, init = 0): number {
  let crc = init;
  for (let i = 0; i < data.length; i++) crc = (crc >>> 8) ^ TABLE[(crc ^ data[i]!) & 0xff]!;
  return crc & 0xffff;
}

/** CRC-16/DNP ("123456789" → 0xEA82). Used by the DNP3 link layer, IEC 870-5 and wired M-Bus. */
export function crc16Dnp(data: Uint8Array): number {
  return crc16DnpRegister(data) ^ 0xffff;
}

/** The two CRC bytes as DNP3 sends them: low byte first. */
export function crc16DnpBytes(data: Uint8Array): Uint8Array {
  const c = crc16Dnp(data);
  return Uint8Array.of(c & 0xff, c >>> 8);
}

/** True when `block` is data followed by its CRC (low byte first). */
export function hasValidCrc16Dnp(block: Uint8Array): boolean {
  return block.length >= 2 && crc16DnpRegister(block) === 0x66c5;
}
