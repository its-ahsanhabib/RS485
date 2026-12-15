// BACnet MS/TP CRCs (ASHRAE 135 Annex G): an 8-bit CRC over the frame header and a 16-bit CRC over
// the data. Both are computed on the bytes in order, finished with a ones complement, and the
// 16-bit value is sent low byte first.

/** One step of the header CRC (x^8 + x^7 + 1). */
function headerStep(dataValue: number, crcValue: number): number {
  let crc = crcValue ^ dataValue;
  crc =
    crc ^ (crc << 1) ^ (crc << 2) ^ (crc << 3) ^ (crc << 4) ^ (crc << 5) ^ (crc << 6) ^ (crc << 7);
  return ((crc & 0xfe) ^ ((crc >> 8) & 1)) & 0xff;
}

/** Header CRC register, starting from 0xFF. A header followed by its CRC byte leaves 0x55. */
export function bacnetHeaderCrcRegister(data: Uint8Array, init = 0xff): number {
  let crc = init;
  for (let i = 0; i < data.length; i++) crc = headerStep(data[i]!, crc);
  return crc;
}

/** The header CRC byte to transmit for the bytes after the preamble: type, destination, source, length (2). */
export function bacnetHeaderCrc(data: Uint8Array): number {
  return ~bacnetHeaderCrcRegister(data) & 0xff;
}

/** True when `headerAndCrc` is those header bytes followed by their CRC byte. */
export function hasValidBacnetHeaderCrc(headerAndCrc: Uint8Array): boolean {
  return headerAndCrc.length >= 2 && bacnetHeaderCrcRegister(headerAndCrc) === 0x55;
}

/** One step of the data CRC (x^16 + x^12 + x^5 + 1). */
function dataStep(dataValue: number, crcValue: number): number {
  const crcLow = (crcValue & 0xff) ^ dataValue;
  return (
    ((crcValue >> 8) ^
      (crcLow << 8) ^
      (crcLow << 3) ^
      (crcLow << 12) ^
      (crcLow >> 4) ^
      (crcLow & 0x0f) ^
      ((crcLow & 0x0f) << 7)) &
    0xffff
  );
}

/** Data CRC register, starting from 0xFFFF. Data followed by its CRC (low byte first) leaves 0xF0B8. */
export function bacnetDataCrcRegister(data: Uint8Array, init = 0xffff): number {
  let crc = init;
  for (let i = 0; i < data.length; i++) crc = dataStep(data[i]!, crc);
  return crc;
}

/** The 16-bit data CRC to transmit (low byte first). */
export function bacnetDataCrc(data: Uint8Array): number {
  return ~bacnetDataCrcRegister(data) & 0xffff;
}

export function bacnetDataCrcBytes(data: Uint8Array): Uint8Array {
  const c = bacnetDataCrc(data);
  return Uint8Array.of(c & 0xff, c >>> 8);
}

/** True when `dataAndCrc` is data followed by its two CRC bytes (low byte first). */
export function hasValidBacnetDataCrc(dataAndCrc: Uint8Array): boolean {
  return dataAndCrc.length >= 2 && bacnetDataCrcRegister(dataAndCrc) === 0xf0b8;
}
