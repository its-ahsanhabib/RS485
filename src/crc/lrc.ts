/** Modbus ASCII LRC: two's complement of the 8-bit sum of the (binary) bytes. */
export function lrc(data: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < data.length; i++) sum = (sum + data[i]!) & 0xff;
  return -sum & 0xff;
}
