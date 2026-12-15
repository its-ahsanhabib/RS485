import './helpers/polyfills';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { deflateSync, strToU8 } from 'fflate';
import { RS485DB } from '../src/store/db';
import {
  MAX_DECODED_BYTES,
  MAX_LINK_CHARS,
  SHARE_PREFIX,
  buildShareDoc,
  decodeShare,
  encodeShare,
  makeShareLink,
  parseShare,
  shareTokenFromHash,
} from '../src/store/share';
import { applyImport, stableStringify } from '../src/store/exportImport';
import { sampleDoc } from './helpers/sampleData';
import type { RegisterMap, Rs485Doc } from '../src/store/types';

let db: RS485DB;
beforeEach(async () => {
  db = new RS485DB(`share-${Math.random()}`);
  await db.open();
  await applyImport(db, sampleDoc(), 'replace');
});
afterEach(async () => {
  db.close();
  await RS485DB.delete(db.name);
});

const BASE = 'https://example.github.io/rs485-toolkit/';

describe('share links', () => {
  it('a packet round-trips through the link and validates like an imported file', async () => {
    const doc = await buildShareDoc(db, 'packet', 'p-1');
    const link = makeShareLink(doc, BASE);
    expect(link.url.startsWith(BASE + SHARE_PREFIX)).toBe(true);
    expect(link.tooLong).toBe(false);
    expect(link.chars).toBeLessThan(900); // a typical packet is a short link
    const token = shareTokenFromHash(new URL(link.url).hash)!;
    const parsed = parseShare(token);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(stableStringify(parsed.doc)).toBe(stableStringify(doc));
    expect(parsed.doc.packets![0]!.name).toBe('Read meter block');
  });

  it('the token is URL-safe (no + / = or spaces) for all kinds of content', () => {
    for (let i = 0; i < 40; i++) {
      const doc: Rs485Doc = {
        schema: 'rs485kit/2',
        packets: [
          {
            id: `x${i}`,
            name: 'é✓ "q" \n' + 'z'.repeat(i * 7),
            protocol: 'modbus-rtu',
            fields: { n: i },
            hex: '01 03',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
        ],
      };
      const t = encodeShare(doc);
      expect(t).toMatch(/^v1\.[A-Za-z0-9_-]+$/);
      expect(decodeShare(t)).toEqual({ ok: true, text: JSON.stringify(doc) });
    }
  });

  it('a register map with 300 entries compresses to a usable link', async () => {
    const entries = Array.from({ length: 300 }, (_, i) => ({
      slave: 1,
      table: 'holding' as const,
      reg: i * 2,
      name: `Channel ${i}`,
      type: 'f32' as const,
      wordOrder: 'ABCD' as const,
      scale: 1,
      offset: 0,
      unit: 'V',
      plot: i % 5 === 0,
    }));
    const map: RegisterMap = { id: 'big', name: 'Big map', entries };
    await db.registerMaps.put(map);
    const doc = await buildShareDoc(db, 'registerMap', 'big');
    const raw = JSON.stringify(doc).length;
    const link = makeShareLink(doc, BASE);
    expect(link.chars).toBeLessThan(raw / 4); // regular data compresses well
    expect(link.tooLong).toBe(link.chars > MAX_LINK_CHARS);
    const parsed = parseShare(link.url.split(SHARE_PREFIX)[1]!);
    expect(parsed.ok && parsed.doc.registerMaps![0]!.entries).toHaveLength(300);
  });

  it('a link that is too long for chat apps is flagged', () => {
    let seed = 1;
    const noise = Array.from({ length: 12000 }, () =>
      String.fromCharCode(33 + ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % 90)),
    ).join('');
    const doc: Rs485Doc = {
      schema: 'rs485kit/2',
      packets: [
        {
          id: 'n',
          name: 'noise',
          protocol: 'x',
          fields: {},
          hex: '',
          notes: noise,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    };
    expect(makeShareLink(doc, BASE).tooLong).toBe(true);
  });

  it('a packet of a custom protocol takes the protocol definition along', async () => {
    await db.packets.put({
      id: 'p-dev',
      name: 'Dev',
      protocol: 'my-device',
      fields: {},
      hex: 'AA 55',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    const doc = await buildShareDoc(db, 'packet', 'p-dev');
    expect(doc.customProtocols!.map((d) => d.id)).toEqual(['my-device']);
    expect((await buildShareDoc(db, 'packet', 'p-1')).customProtocols).toBeUndefined();
    expect(parseShare(makeShareLink(doc, BASE).url.split(SHARE_PREFIX)[1]!).ok).toBe(true);
  });

  it('importing a shared packet twice changes nothing the second time (merge, identical)', async () => {
    const doc = await buildShareDoc(db, 'packet', 'p-1');
    const other = new RS485DB(`share2-${Math.random()}`);
    await other.open();
    const parsed = parseShare(makeShareLink(doc, BASE).url.split(SHARE_PREFIX)[1]!);
    if (!parsed.ok) throw new Error('parse');
    expect((await applyImport(other, parsed.doc, 'merge')).added.packets).toBe(1);
    expect((await applyImport(other, parsed.doc, 'merge')).unchanged.packets).toBe(1);
    other.close();
    await RS485DB.delete(other.name);
  });

  it('building fails clearly for a record that was deleted', async () => {
    await expect(buildShareDoc(db, 'packet', 'nope')).rejects.toThrow(/no longer exists/);
    await expect(buildShareDoc(db, 'registerMap', 'nope')).rejects.toThrow(/no longer exists/);
  });
});

describe('receiving a link: damaged, foreign and hostile input', () => {
  it('rejects tokens from another version, garbage and truncation without throwing', () => {
    expect(decodeShare('v9.abc').ok).toBe(false);
    expect(decodeShare('').ok).toBe(false);
    expect(decodeShare('v1.').ok).toBe(false);
    expect(decodeShare('v1.!!!!').ok).toBe(false);
    const good = encodeShare({ schema: 'rs485kit/2', packets: [] });
    const cut = decodeShare(good.slice(0, good.length - 6));
    expect(cut.ok).toBe(false);
    for (const t of ['v1.AAAA', 'v1.' + 'A'.repeat(200), 'v1.' + btoa('hello').replace(/=/g, '')])
      expect(decodeShare(t).ok).toBe(false);
  });

  it('a decompression bomb is refused instead of expanding in memory', () => {
    const bomb = deflateSync(strToU8('0'.repeat(MAX_DECODED_BYTES * 20)), { level: 9 });
    expect(bomb.length).toBeLessThan(MAX_DECODED_BYTES / 10); // ~40 KB on the wire for 40 MB of output…
    let bin = '';
    bomb.forEach((b) => (bin += String.fromCharCode(b)));
    const token = 'v1.' + btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const r = decodeShare(token);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/more data than is allowed/);
  });

  it('valid compression of something that is not a document gets the normal import errors', () => {
    const wrap = (text: string) =>
      'v1.' +
      btoa(String.fromCharCode(...deflateSync(strToU8(text))))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
    const r1 = parseShare(wrap('{nope'));
    expect(!r1.ok && r1.errors[0]).toMatch(/Not valid JSON/);
    const r2 = parseShare(wrap(JSON.stringify({ schema: 'rs485kit/2', packets: [{ id: 'x' }] })));
    expect(!r2.ok && r2.errors.join(' ')).toMatch(/missing required field/);
    const r3 = parseShare(wrap(JSON.stringify({ schema: 'rs485kit/9' })));
    expect(!r3.ok && r3.errors[0]).toMatch(/newer/);
  });

  it('shareTokenFromHash only reads our fragment', () => {
    expect(shareTokenFromHash('#share=v1.abc')).toBe('v1.abc');
    expect(shareTokenFromHash('#other')).toBeNull();
    expect(shareTokenFromHash('')).toBeNull();
    expect(shareTokenFromHash('#h-wiring')).toBeNull(); // the Help page's own anchors are not links
  });
});
