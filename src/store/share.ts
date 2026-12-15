import { Inflate, deflateSync, strFromU8, strToU8 } from 'fflate';
import type { RS485DB } from './db';
import { parseImport, type ParseResult } from './exportImport';
import { SCHEMA_ID, type Rs485Doc } from './types';

/** The link carries its data after `#share=`. Browsers never send the fragment to a server. */
export const SHARE_PREFIX = '#share=';
const VERSION = 'v1.';
/** Longest link we will hand out. Browsers and chat apps handle ~8 000 characters reliably. */
export const MAX_LINK_CHARS = 8000;
/** A shared payload may not inflate beyond this (guards against decompression bombs). */
export const MAX_DECODED_BYTES = 2_000_000;

// ---- base64url over bytes ----------------------------------------------------------------------

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(s: string): Uint8Array {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// ---- encode / decode ---------------------------------------------------------------------------

/** Compress a document into the token that follows `#share=`. */
export function encodeShare(doc: Rs485Doc): string {
  return VERSION + toBase64Url(deflateSync(strToU8(JSON.stringify(doc)), { level: 9 }));
}

export type DecodeResult = { ok: true; text: string } | { ok: false; error: string };

/** Reverse of `encodeShare`. Never throws; refuses anything that inflates beyond MAX_DECODED_BYTES. */
export function decodeShare(token: string): DecodeResult {
  if (!token.startsWith(VERSION)) {
    return {
      ok: false,
      error: 'This link was made by a different version of the app (or is damaged).',
    };
  }
  try {
    const packed = fromBase64Url(token.slice(VERSION.length));
    const chunks: Uint8Array[] = [];
    let total = 0;
    const inf = new Inflate((chunk) => {
      total += chunk.length;
      if (total > MAX_DECODED_BYTES) throw new Error('too large');
      chunks.push(chunk);
    });
    inf.push(packed, true);
    if (total === 0) throw new Error('empty');
    const out = new Uint8Array(total);
    let o = 0;
    for (const c of chunks) {
      out.set(c, o);
      o += c.length;
    }
    return { ok: true, text: strFromU8(out) };
  } catch (e) {
    const big = e instanceof Error && e.message === 'too large';
    return {
      ok: false,
      error: big
        ? 'This link expands to more data than is allowed.'
        : 'This link is damaged or incomplete.',
    };
  }
}

/** The token in a location hash (`#share=…`), or null. */
export function shareTokenFromHash(hash: string): string | null {
  return hash.startsWith(SHARE_PREFIX) ? hash.slice(SHARE_PREFIX.length) : null;
}

/** Decode and validate a shared token exactly like an imported file. */
export function parseShare(token: string): ParseResult {
  const d = decodeShare(token);
  if (!d.ok) return { ok: false, errors: [d.error] };
  return parseImport(d.text);
}

// ---- building a link ---------------------------------------------------------------------------

export type ShareKind = 'packet' | 'registerMap';

/**
 * A small document holding one record. A packet of a custom protocol brings that protocol's
 * definition along, so the receiver can open it.
 */
export async function buildShareDoc(db: RS485DB, kind: ShareKind, id: string): Promise<Rs485Doc> {
  const doc: Rs485Doc = { schema: SCHEMA_ID };
  if (kind === 'packet') {
    const p = await db.packets.get(id);
    if (!p) throw new Error('That packet no longer exists.');
    doc.packets = [p];
    const def = await db.customProtocols.get(p.protocol);
    if (def) doc.customProtocols = [def];
  } else {
    const m = await db.registerMaps.get(id);
    if (!m) throw new Error('That register map no longer exists.');
    doc.registerMaps = [m];
  }
  return doc;
}

export interface ShareLink {
  url: string;
  chars: number;
  tooLong: boolean;
}

/** `base` is the page address without a fragment. */
export function makeShareLink(doc: Rs485Doc, base: string): ShareLink {
  const url = base.split('#')[0] + SHARE_PREFIX + encodeShare(doc);
  return { url, chars: url.length, tooLong: url.length > MAX_LINK_CHARS };
}
