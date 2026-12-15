import { crc16ModbusBytes } from './crc16modbus';
import { lrc } from './lrc';

export { crc16Modbus, crc16ModbusBytes, hasValidCrc16Modbus } from './crc16modbus';
export { lrc } from './lrc';
export { sum8, xor8, crc8, profibusFcs } from './checksum8';
export { crc16Dnp, crc16DnpBytes, crc16DnpRegister, hasValidCrc16Dnp } from './crc16dnp';
export {
  bacnetDataCrc,
  bacnetDataCrcBytes,
  bacnetDataCrcRegister,
  bacnetHeaderCrc,
  bacnetHeaderCrcRegister,
  hasValidBacnetDataCrc,
  hasValidBacnetHeaderCrc,
} from './bacnet';
export { crc16Ccitt } from './crc16ccitt';

export type ChecksumKind = 'none' | 'crc16-modbus' | 'lrc';

/** Return a new array: `data` followed by the chosen checksum. */
export function appendChecksum(data: Uint8Array, kind: ChecksumKind): Uint8Array {
  const tail =
    kind === 'crc16-modbus'
      ? crc16ModbusBytes(data)
      : kind === 'lrc'
        ? Uint8Array.of(lrc(data))
        : new Uint8Array(0);
  const out = new Uint8Array(data.length + tail.length);
  out.set(data, 0);
  out.set(tail, data.length);
  return out;
}
