import { appendChecksum, type ChecksumKind } from '../../crc';
import { concatBytes, encodeAscii, parseHex, type ByteParseResult } from '../../util/hex';

export type SendFormat = 'hex' | 'ascii';
export type Eol = 'none' | 'cr' | 'lf' | 'crlf';
export type { ChecksumKind };

export const EOL_BYTES: Record<Eol, Uint8Array> = {
  none: new Uint8Array(0),
  cr: Uint8Array.of(0x0d),
  lf: Uint8Array.of(0x0a),
  crlf: Uint8Array.of(0x0d, 0x0a),
};

export interface ComposeInput {
  format: SendFormat;
  text: string;
  eol: Eol;
  checksum: ChecksumKind;
}

/**
 * Turn the terminal form into the bytes to transmit: payload, then the checksum over the
 * payload, then the line ending (so a CRLF terminator never ends up inside the checksum).
 */
export function composePayload(input: ComposeInput): ByteParseResult {
  const payload = input.format === 'hex' ? parseHex(input.text) : encodeAscii(input.text);
  if (payload.error) return payload;
  if (payload.bytes.length === 0) return { bytes: new Uint8Array(0), error: null };
  const withSum = appendChecksum(payload.bytes, input.checksum);
  return { bytes: concatBytes(withSum, EOL_BYTES[input.eol]), error: null };
}
