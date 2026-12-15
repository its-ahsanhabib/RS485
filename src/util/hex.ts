/** Format bytes as upper-case hex, e.g. `01 03 C5 CD`. */
export function formatHex(bytes: Uint8Array, sep = ' '): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    if (i > 0) out += sep;
    out += (bytes[i]! < 16 ? '0' : '') + bytes[i]!.toString(16).toUpperCase();
  }
  return out;
}

export interface ByteParseResult {
  bytes: Uint8Array;
  /** null when the input is valid (an empty input is valid and gives zero bytes). */
  error: string | null;
}

const fail = (error: string): ByteParseResult => ({ bytes: new Uint8Array(0), error });

/**
 * Tolerant hex parser. Accepts `01 03`, `0x01,0x03`, `0103`, `01:03`, `\x01\x03`.
 * Separators: whitespace , ; : -. A single digit is one byte (`1` → 01). A longer token must
 * have an even digit count and is split into bytes, so `0x0103` is `01 03`.
 */
export function parseHex(text: string): ByteParseResult {
  const out: number[] = [];
  const tokens = text.split(/[\s,;:-]+/).filter((t) => t.length > 0);
  for (const token of tokens) {
    // `\x01\x03` has no separators between escapes, so split those first.
    const parts = token.includes('\\') ? token.split(/\\x/i).filter(Boolean) : [token];
    for (const part of parts) {
      const digits = part.replace(/^0x/i, '');
      if (!/^[0-9a-f]+$/i.test(digits)) return fail(`Invalid hex "${part}"`);
      if (digits.length === 1) {
        out.push(parseInt(digits, 16));
      } else if (digits.length % 2 !== 0) {
        return fail(`Odd number of hex digits in "${part}"`);
      } else {
        for (let i = 0; i < digits.length; i += 2) out.push(parseInt(digits.slice(i, i + 2), 16));
      }
    }
  }
  return { bytes: Uint8Array.from(out), error: null };
}

/**
 * Encode text to bytes (UTF-8). Escapes: `\r \n \t \0 \\` and `\xNN` for arbitrary bytes.
 */
export function encodeAscii(text: string): ByteParseResult {
  const enc = new TextEncoder();
  const out: number[] = [];
  let literal = '';
  const flush = () => {
    if (literal) out.push(...enc.encode(literal));
    literal = '';
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch !== '\\') {
      literal += ch;
      continue;
    }
    const next = text[i + 1];
    if (next === undefined) return fail('Text ends with a lone backslash');
    flush();
    i++;
    if (next === 'r') out.push(0x0d);
    else if (next === 'n') out.push(0x0a);
    else if (next === 't') out.push(0x09);
    else if (next === '0') out.push(0x00);
    else if (next === '\\') out.push(0x5c);
    else if (next === 'x' || next === 'X') {
      const h = text.slice(i + 1, i + 3);
      if (!/^[0-9a-f]{2}$/i.test(h)) return fail(`Bad \\x escape near "\\x${h}"`);
      out.push(parseInt(h, 16));
      i += 2;
    } else return fail(`Unknown escape "\\${next}"`);
  }
  flush();
  return { bytes: Uint8Array.from(out), error: null };
}

/** Printable ASCII as-is, everything else as `.`. */
export function toAscii(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    s += b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.';
  }
  return s;
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
