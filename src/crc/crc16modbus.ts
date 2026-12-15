const TABLE: Uint16Array = (() => {
  const t = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xa001 : c >>> 1;
    t[i] = c;
  }
  return t;
})();

/** Feed one byte into a running CRC. A frame that includes its own CRC ends at residue 0. */
export function crc16Step(crc: number, byte: number): number {
  return (crc >>> 8) ^ TABLE[(crc ^ byte) & 0xff]!;
}

/** CRC-16/MODBUS (poly 0xA001 reflected, init 0xFFFF). Returns the 16-bit value. */
export function crc16Modbus(data: Uint8Array, init = 0xffff): number {
  let crc = init;
  for (let i = 0; i < data.length; i++) {
    crc = (crc >>> 8) ^ TABLE[(crc ^ data[i]!) & 0xff]!;
  }
  return crc & 0xffff;
}

/** The two CRC bytes in Modbus wire order (low byte first). */
export function crc16ModbusBytes(data: Uint8Array): Uint8Array {
  const crc = crc16Modbus(data);
  return Uint8Array.of(crc & 0xff, crc >>> 8);
}

/** True when the last two bytes of `frame` are a valid Modbus CRC over the rest. */
export function hasValidCrc16Modbus(frame: Uint8Array): boolean {
  if (frame.length < 3) return false;
  const body = frame.subarray(0, frame.length - 2);
  const crc = crc16Modbus(body);
  return frame[frame.length - 2] === (crc & 0xff) && frame[frame.length - 1] === crc >>> 8;
}
