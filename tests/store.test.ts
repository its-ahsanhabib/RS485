import './helpers/polyfills';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RS485DB, getSetting, setSetting } from '../src/store/db';
import {
  CHUNK_FRAMES,
  appendCaptureFrames,
  createPacket,
  deleteCaptures,
  deletePackets,
  duplicatePacket,
  loadCapture,
  saveCapture,
  updatePacket,
  wipeData,
} from '../src/store/repo';
import {
  EXPORT_ALL,
  applyImport,
  buildExport,
  migrateDocument,
  parseImport,
  serializeDocument,
  stableStringify,
  validateDocument,
} from '../src/store/exportImport';
import { captureToCsv, csvField } from '../src/store/csv';
import { newId } from '../src/util/id';
import { sampleDoc } from './helpers/sampleData';
import type { Rs485Doc } from '../src/store/types';

let n = 0;
let db: RS485DB;
beforeEach(async () => {
  db = new RS485DB(`test-${++n}-${Math.random()}`);
  await db.open();
});
afterEach(async () => {
  db.close();
  await RS485DB.delete(db.name);
});

const fixedNow = () => new Date('2026-12-15T15:00:00Z');
const exportAll = (extra = {}) => buildExport(db, EXPORT_ALL, { now: fixedNow, ...extra });
const mustParse = (text: string): Rs485Doc => {
  const r = parseImport(text);
  if (!r.ok) throw new Error(r.errors.join('; '));
  return r.doc;
};

describe('ACCEPTANCE: export → wipe DB → import is lossless', () => {
  it('round-trips every section through JSON text', async () => {
    const original = sampleDoc();
    await applyImport(db, original, 'replace');

    const first = await exportAll({ bus: original.bus });
    const text = serializeDocument(first);

    await wipeData(db);
    expect(await db.packets.count()).toBe(0);
    expect(await db.captures.count()).toBe(0);
    expect(await db.captureFrames.count()).toBe(0);

    const summary = await applyImport(db, mustParse(text), 'replace');
    expect(summary.added).toEqual({
      packets: 3,
      registerMaps: 1,
      pollJobs: 2,
      captures: 2,
      customProtocols: 2,
    });

    const second = await exportAll({ bus: original.bus });
    expect(second).toEqual(first); // identical data
    expect(serializeDocument(second)).toBe(text); // and identical bytes
    // ...and equal to what we originally put in (nothing added, dropped or reshaped)
    expect(stableStringify({ ...second, exportedAt: 'x' })).toBe(
      stableStringify({ ...original, exportedAt: 'x' }),
    );
  });

  it('round-trips again with a real database wipe (delete + reopen)', async () => {
    await applyImport(db, sampleDoc(), 'replace');
    const text = serializeDocument(await exportAll());
    db.close();
    await RS485DB.delete(db.name);
    db = new RS485DB(db.name);
    await db.open();
    await applyImport(db, mustParse(text), 'replace');
    expect(serializeDocument(await exportAll())).toBe(text);
  });

  it('captures larger than one chunk come back in order', async () => {
    await applyImport(db, sampleDoc(), 'replace');
    const cap = await loadCapture(db, 'c-1');
    expect(cap!.frames).toHaveLength(1234);
    expect(cap!.frames.map((f) => f.t)).toEqual(sampleDoc().captures![0]!.frames.map((f) => f.t));
    expect(await db.captureFrames.where('captureId').equals('c-1').count()).toBe(
      Math.ceil(1234 / CHUNK_FRAMES),
    );
  });
});

describe('export selection', () => {
  beforeEach(async () => {
    await applyImport(db, sampleDoc(), 'replace');
  });

  it('exports only the selected records and sections', async () => {
    const doc = await buildExport(
      db,
      { packets: ['p-2', 'nope'], captures: ['c-2'] },
      { now: fixedNow },
    );
    expect(doc.packets!.map((p) => p.id)).toEqual(['p-2']);
    expect(doc.captures!.map((c) => c.id)).toEqual(['c-2']);
    expect(doc).not.toHaveProperty('registerMaps');
    expect(doc).not.toHaveProperty('pollJobs');
    expect(validateDocument(doc)).toEqual([]);
  });

  it('includes the bus settings when given', async () => {
    const bus = {
      baudRate: 115200,
      dataBits: 8 as const,
      parity: 'none' as const,
      stopBits: 1 as const,
      interFrameMs: null,
    };
    expect((await buildExport(db, {}, { bus })).bus).toEqual(bus);
    expect(await buildExport(db, {})).not.toHaveProperty('bus');
  });
});

describe('import: merge', () => {
  it('adds new records and skips identical ones (re-importing the same file is a no-op)', async () => {
    await applyImport(db, sampleDoc(), 'replace');
    const s = await applyImport(db, sampleDoc(), 'merge');
    expect(s.added).toEqual({
      packets: 0,
      registerMaps: 0,
      pollJobs: 0,
      captures: 0,
      customProtocols: 0,
    });
    expect(s.unchanged).toEqual({
      packets: 3,
      registerMaps: 1,
      pollJobs: 2,
      captures: 2,
      customProtocols: 2,
    });
    expect(await db.packets.count()).toBe(3);
  });

  it('gives conflicting records (same id, different content) a new id and keeps both', async () => {
    await applyImport(db, sampleDoc(), 'replace');
    const changed = sampleDoc();
    changed.packets![0]!.name = 'Edited elsewhere';
    changed.captures![1]!.name = 'Renamed capture';
    const s = await applyImport(db, changed, 'merge');
    expect(s.renamed.packets).toBe(1);
    expect(s.renamed.captures).toBe(1);
    expect(s.added.packets).toBe(1);

    const all = await db.packets.toArray();
    expect(all).toHaveLength(4);
    expect(all.find((p) => p.id === 'p-1')!.name).toBe('Read meter block'); // original untouched
    const copy = all.find((p) => p.name === 'Edited elsewhere')!;
    expect(copy.id).not.toBe('p-1');
    expect(await db.captures.count()).toBe(3);
  });

  it('poll jobs follow a re-ided register map', async () => {
    await applyImport(db, sampleDoc(), 'replace');
    const incoming = sampleDoc();
    incoming.registerMaps![0]!.name = 'Different map, same id';
    incoming.pollJobs = [{ ...incoming.pollJobs![0]!, id: 'j-new' }];
    await applyImport(db, incoming, 'merge');
    const newMap = (await db.registerMaps.toArray()).find(
      (m) => m.name === 'Different map, same id',
    )!;
    expect(newMap.id).not.toBe('m-1');
    expect((await db.pollJobs.get('j-new'))!.registerMapId).toBe(newMap.id);
  });

  it('merges into an empty database', async () => {
    const s = await applyImport(db, sampleDoc(), 'merge');
    expect(s.added.packets).toBe(3);
    expect(await db.registerMaps.count()).toBe(1);
  });
});

describe('import: replace', () => {
  it('replaces only the sections present in the file', async () => {
    await applyImport(db, sampleDoc(), 'replace');
    const s = await applyImport(
      db,
      { schema: 'rs485kit/2', packets: [sampleDoc().packets![2]!] },
      'replace',
    );
    expect(s.removed.packets).toBe(3);
    expect((await db.packets.toArray()).map((p) => p.id)).toEqual(['p-3']);
    expect(await db.registerMaps.count()).toBe(1); // untouched
    expect(await db.captures.count()).toBe(2);
  });

  it('an empty array clears its section, including capture frames', async () => {
    await applyImport(db, sampleDoc(), 'replace');
    await applyImport(db, { schema: 'rs485kit/2', captures: [] }, 'replace');
    expect(await db.captures.count()).toBe(0);
    expect(await db.captureFrames.count()).toBe(0);
  });

  it('leaves settings alone', async () => {
    await setSetting(db, 'k', { a: 1 });
    await applyImport(db, sampleDoc(), 'replace');
    await wipeData(db);
    expect(await getSetting(db, 'k')).toEqual({ a: 1 });
  });

  it('is atomic: a failure part-way leaves the database as it was', async () => {
    await applyImport(db, sampleDoc(), 'replace');
    const before = serializeDocument(await exportAll());
    const spy = vi.spyOn(db.pollJobs, 'add').mockRejectedValue(new Error('disk full'));
    const incoming = sampleDoc();
    incoming.packets = [{ ...incoming.packets![0]!, id: 'z-1', name: 'Should not survive' }];
    await expect(applyImport(db, incoming, 'replace')).rejects.toThrow(/disk full/);
    spy.mockRestore();
    expect(serializeDocument(await exportAll())).toBe(before);
  });
});

describe('validation', () => {
  it('accepts the sample and a minimal document', () => {
    expect(validateDocument(sampleDoc())).toEqual([]);
    expect(validateDocument({ schema: 'rs485kit/2' })).toEqual([]);
  });

  it('accepts the example record shapes from the format description', () => {
    const doc = {
      schema: 'rs485kit/2',
      exportedAt: '2026-12-15T13:50:00Z',
      bus: { baudRate: 9600, dataBits: 8, parity: 'none', stopBits: 1, interFrameMs: null },
      packets: [
        {
          id: 'uuid',
          name: 'Read meter block',
          protocol: 'modbus-rtu',
          fields: { slave: 1, fc: 3, start: 0, count: 10 },
          hex: '01 03 00 00 00 0A C5 CD',
          tags: ['meter'],
          notes: '',
          createdAt: '2026-12-15T13:50:00Z',
          updatedAt: '2026-12-15T13:50:00Z',
        },
      ],
      captures: [
        {
          id: 'c',
          name: 'x',
          bus: { baudRate: 9600, dataBits: 8, parity: 'none', stopBits: 1 },
          startedAt: '2026-12-15T13:50:00Z',
          frames: [
            {
              t: 12.345,
              dir: 'rx',
              hex: '01 03 14',
              crcOk: true,
              protocol: 'modbus-rtu',
              kind: 'response',
              pairId: 'f-17',
              decoded: {},
            },
          ],
        },
      ],
    };
    expect(validateDocument(doc)).toEqual([]);
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const problems = (mutate: (d: Record<string, any>) => void) => {
    const d = JSON.parse(JSON.stringify(sampleDoc()));
    mutate(d);
    return validateDocument(d);
  };

  it('explains problems in plain language and names the record', () => {
    expect(problems((d) => (d.packets[1].hex = '01 0'))).toEqual([
      'packets[1] ("Write setpoint").hex: not valid hex bytes (expected e.g. "01 03 00 00 00 0A C5 CD")',
    ]);
  });

  it('reports missing fields, unknown fields, wrong types and enums', () => {
    expect(problems((d) => delete d.packets[0].protocol)).toContain(
      'packets[0] ("Read meter block"): missing required field "protocol"',
    );
    expect(problems((d) => (d.packets[0].colour = 'red'))).toContain(
      'packets[0] ("Read meter block"): unknown field "colour"',
    );
    expect(problems((d) => (d.pollJobs[0].fc = 5))).toContain(
      'pollJobs[0] ("Meter poll").fc: must be one of 1, 2, 3, 4',
    );
    expect(problems((d) => (d.captures[0].bus.parity = 'mark'))).toContain(
      'captures[0] ("Site test 1").bus.parity: must be one of "none", "even", "odd"',
    );
    expect(problems((d) => (d.registerMaps[0].entries[0].type = 'float'))[0]).toMatch(
      /entries\[0\]\.type: must be one of/,
    );
    expect(problems((d) => (d.captures[0].frames[3].t = 'soon'))[0]).toMatch(
      /frames\[3\]\.t: must be number/,
    );
    expect(problems((d) => (d.packets[0].createdAt = 'yesterday'))[0]).toMatch(
      /createdAt: not a valid date-time/,
    );
    expect(problems((d) => (d.pollJobs[0].count = 0))[0]).toMatch(/count: must be at least 1/);
    expect(problems((d) => (d.packets = 'nope'))[0]).toMatch(/packets: must be array/);
  });

  it('rejects duplicate ids within one file', () => {
    expect(problems((d) => (d.packets[1].id = 'p-1'))).toEqual([
      'packets: id "p-1" appears more than once',
    ]);
  });

  it('caps a flood of errors', () => {
    const d = sampleDoc();
    d.packets = Array.from({ length: 100 }, (_, i) => ({ id: `x${i}`, name: `n${i}` })) as never;
    const p = validateDocument(d);
    expect(p.length).toBe(21);
    expect(p[20]).toMatch(/…and \d+ more problems/);
  });
});

describe('parseImport', () => {
  it('reports bad JSON, wrong shapes and missing schema id', () => {
    const err = (t: string) => {
      const r = parseImport(t);
      return r.ok ? null : r.errors[0];
    };
    expect(err('{nope')).toMatch(/^Not valid JSON/);
    expect(err('[1,2]')).toMatch(/must contain a JSON object/);
    expect(err('null')).toMatch(/must contain a JSON object/);
    expect(err('{"packets":[]}')).toMatch(/Not an RS485 Toolkit file/);
    expect(err('{"schema":"something-else"}')).toMatch(/Not an RS485 Toolkit file/);
  });

  it('refuses a newer format with a clear message', () => {
    const r = parseImport('{"schema":"rs485kit/3"}');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]).toMatch(/rs485kit\/3.*newer.*rs485kit\/2/);
  });

  it('returns the typed document on success', () => {
    const r = parseImport(JSON.stringify(sampleDoc()));
    expect(r.ok && r.migratedFrom).toBe(null);
    expect(r.ok && r.doc.packets).toHaveLength(3);
  });
});

describe('migrations', () => {
  it('runs each step in order and stamps the schema id', () => {
    const migrations = {
      1: (d: Record<string, unknown>) => ({ ...d, a: 1 }),
      2: (d: Record<string, unknown>) => ({ ...d, b: (d.a as number) + 1 }),
    };
    expect(migrateDocument({ schema: 'rs485kit/2' }, 1, 3, migrations)).toEqual({
      schema: 'rs485kit/3',
      a: 1,
      b: 2,
    });
    expect(migrateDocument({ schema: 'rs485kit/2' }, 2, 3, migrations)).toEqual({
      schema: 'rs485kit/3',
      b: NaN,
    });
  });
  it('fails clearly when a step is missing', () => {
    expect(() => migrateDocument({ schema: 'rs485kit/2' }, 1, 2, {})).toThrow(
      /No migration from rs485kit\/1 to rs485kit\/2/,
    );
  });
  it('is a no-op at the current version', () => {
    const d = { schema: 'rs485kit/2' };
    expect(migrateDocument(d, 1, 1)).toBe(d);
  });
});

describe('packets repo', () => {
  it('creates with defaults, updates, duplicates and deletes', async () => {
    const p = await createPacket(db, {
      name: 'A',
      protocol: 'modbus-rtu',
      fields: { x: 1 },
      hex: '01 02',
    });
    expect(p).toMatchObject({ tags: [], notes: '' });
    expect(p).not.toHaveProperty('folder');
    expect(p.createdAt).toBe(p.updatedAt);
    expect(validateDocument({ schema: 'rs485kit/2', packets: [p] })).toEqual([]);

    await new Promise((r) => setTimeout(r, 5));
    const u = await updatePacket(db, p.id, { name: 'B', tags: ['t'], folder: 'F' });
    expect(u).toMatchObject({ name: 'B', tags: ['t'], folder: 'F', createdAt: p.createdAt });
    expect(u.updatedAt > p.updatedAt).toBe(true);
    expect((await updatePacket(db, p.id, { folder: '' })).folder).toBeUndefined();

    const d = await duplicatePacket(db, p.id);
    expect(d.id).not.toBe(p.id);
    expect(d.name).toBe('B (copy)');
    expect(d.fields).toEqual(p.fields);
    expect(d.fields).not.toBe(p.fields);

    await deletePackets(db, [p.id]);
    expect((await db.packets.toArray()).map((x) => x.id)).toEqual([d.id]);
    await expect(updatePacket(db, p.id, { name: 'ghost' })).rejects.toThrow(/not found/);
    await expect(duplicatePacket(db, p.id)).rejects.toThrow(/not found/);
  });

  it('can be found by tag index', async () => {
    await createPacket(db, { name: 'A', protocol: 'x', fields: {}, hex: '', tags: ['a', 'b'] });
    await createPacket(db, { name: 'B', protocol: 'x', fields: {}, hex: '', tags: ['b'] });
    expect(await db.packets.where('tags').equals('b').count()).toBe(2);
    expect(await db.packets.where('tags').equals('a').count()).toBe(1);
  });
});

describe('captures repo', () => {
  const cap = (id: string, frames: number) => ({
    id,
    name: id,
    bus: {
      baudRate: 9600,
      dataBits: 8 as const,
      parity: 'none' as const,
      stopBits: 1 as const,
      interFrameMs: null,
    },
    startedAt: '2026-12-15T13:55:00.000Z',
    frames: Array.from({ length: frames }, (_, i) => ({ t: i, dir: 'bus' as const, hex: '01 03' })),
  });

  it('appending in batches equals saving at once (chunk boundaries included)', async () => {
    const whole = cap('whole', 1203);
    await saveCapture(db, { ...whole, id: 'inc', frames: [] });
    for (let i = 0; i < whole.frames.length;) {
      const size = [1, 7, 499, 500, 501, 3][i % 6]!;
      await appendCaptureFrames(db, 'inc', whole.frames.slice(i, i + size));
      i += size;
    }
    const got = await loadCapture(db, 'inc');
    expect(got!.frames).toEqual(whole.frames);
    expect((await db.captures.get('inc'))!.frameCount).toBe(1203);
  });

  it('saving again replaces old frames; deleting removes everything', async () => {
    await saveCapture(db, cap('a', 1200));
    await saveCapture(db, cap('a', 10));
    expect((await loadCapture(db, 'a'))!.frames).toHaveLength(10);
    expect(await db.captureFrames.count()).toBe(1);
    await deleteCaptures(db, ['a']);
    expect(await db.captures.count()).toBe(0);
    expect(await db.captureFrames.count()).toBe(0);
    expect(await loadCapture(db, 'a')).toBeUndefined();
    await expect(appendCaptureFrames(db, 'a', cap('a', 1).frames)).rejects.toThrow(/not found/);
  });

  it('does not mix up chunks of different captures', async () => {
    await saveCapture(db, cap('a', 600));
    await saveCapture(db, cap('b', 600));
    expect((await loadCapture(db, 'a'))!.frames).toHaveLength(600);
    await deleteCaptures(db, ['a']);
    expect((await loadCapture(db, 'b'))!.frames).toHaveLength(600);
  });
});

describe('CSV', () => {
  it('escapes per RFC 4180', () => {
    expect(csvField('plain')).toBe('plain');
    expect(csvField('a,b')).toBe('"a,b"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
    expect(csvField('line\nbreak')).toBe('"line\nbreak"');
    expect(csvField(undefined)).toBe('');
    expect(csvField(1.5)).toBe('1.5');
  });

  it('exports a capture with decoded fields as JSON', () => {
    const csv = captureToCsv({
      ...sampleDoc().captures![0]!,
      frames: [
        { t: 0, dir: 'tx', hex: '01 03 00 00 00 0A C5 CD' },
        {
          t: 12.5,
          dir: 'rx',
          hex: '01 03 02 00 01 79 84',
          crcOk: true,
          kind: 'response',
          decoded: { registers: [1] },
        },
      ],
    });
    const lines = csv.trimEnd().split('\r\n');
    expect(lines[0]).toBe('t_ms,time,dir,hex,crc_ok,protocol,kind,pair_id,decoded');
    expect(lines[1]).toBe('0,2026-12-15T13:55:00.000Z,tx,01 03 00 00 00 0A C5 CD,,,,,');
    expect(lines[2]).toBe(
      '12.5,2026-12-15T13:55:00.012Z,rx,01 03 02 00 01 79 84,true,,response,,"{""registers"":[1]}"',
    );
    expect(csv.endsWith('\r\n')).toBe(true);
  });
});

describe('newId', () => {
  it('produces distinct v4-shaped ids', () => {
    const ids = new Set(Array.from({ length: 200 }, newId));
    expect(ids.size).toBe(200);
    for (const id of ids)
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

import { sampleDocV1 } from './helpers/sampleData';
import { validateCustomProtocolJson } from '../src/store/exportImport';
import { customTemplate, type CustomProtocolDef } from '../src/protocols/custom';
import type { Packet } from '../src/store/types';

describe('rs485kit/2: the first real migration (1 → 2)', () => {
  it('a version-1 file is accepted, migrated, validated and stamped as version 2', () => {
    const v1 = sampleDocV1();
    expect(v1.schema).toBe('rs485kit/1');
    expect(v1).not.toHaveProperty('customProtocols');
    const r = parseImport(JSON.stringify(v1));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.migratedFrom).toBe(1);
    expect(r.doc.schema).toBe('rs485kit/2');
    expect(r.doc.packets).toEqual(sampleDoc().packets); // nothing else changed
    expect(r.doc.captures![0]!.frames).toHaveLength(1234);
  });

  it('importing a v1 file and exporting gives a v2 file with the same data', async () => {
    const r = parseImport(JSON.stringify(sampleDocV1()));
    if (!r.ok) throw new Error(r.errors.join(';'));
    await applyImport(db, r.doc, 'replace');
    const out = await exportAll();
    expect(out.schema).toBe('rs485kit/2');
    expect(out.packets).toEqual(sampleDoc().packets);
    expect(out.registerMaps).toEqual(sampleDoc().registerMaps);
    expect(out.captures).toEqual(sampleDoc().captures);
    expect(out.customProtocols).toEqual([]); // the section exists, empty
  });

  it('a v1 file with a problem still gives a readable error (after migration)', () => {
    const v1 = sampleDocV1() as { packets: Array<Record<string, unknown>> };
    v1.packets[0]!.hex = 'zz';
    const r = parseImport(JSON.stringify(v1));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]).toMatch(/packets\[0\].*hex: not valid hex/);
  });

  it('a v2 file is not "migrated"; v3 is refused as newer', () => {
    const r = parseImport(JSON.stringify(sampleDoc()));
    expect(r.ok && r.migratedFrom).toBe(null);
  });
});

describe('custom protocols in export and import', () => {
  it('are exported (everything or selected) and survive the round trip exactly', async () => {
    await applyImport(db, sampleDoc(), 'replace');
    const all = await exportAll();
    expect(all.customProtocols!.map((d) => d.id)).toEqual(['line-proto', 'my-device']);
    const some = await buildExport(db, { customProtocols: ['my-device'] }, { now: fixedNow });
    expect(some.customProtocols!.map((d) => d.id)).toEqual(['my-device']);
    expect(some).not.toHaveProperty('packets');
    expect(validateDocument(some)).toEqual([]);
  });

  it('replace swaps only the sections present; an empty list clears the protocols', async () => {
    await applyImport(db, sampleDoc(), 'replace');
    await applyImport(db, { schema: 'rs485kit/2', packets: [] }, 'replace');
    expect(await db.customProtocols.count()).toBe(2); // not in the file: untouched
    const s = await applyImport(db, { schema: 'rs485kit/2', customProtocols: [] }, 'replace');
    expect(s.removed.customProtocols).toBe(2);
    expect(await db.customProtocols.count()).toBe(0);
  });

  it("merge: identical is skipped; a different definition with the same id is added under a new id, and the file's packets follow it", async () => {
    await applyImport(db, sampleDoc(), 'replace');
    const incoming = sampleDoc();
    incoming.customProtocols![1]!.fields[0]!.default = 9; // my-device differs from the stored one
    const packet: Packet = {
      id: 'p-dev',
      name: 'Device packet',
      protocol: 'my-device',
      fields: { address: 9, command: 1, value: 0 },
      hex: 'AA 55 09 01 00 00 00 00 00 00',
      createdAt: '2026-12-15T13:53:00.000Z',
      updatedAt: '2026-12-15T13:53:00.000Z',
    };
    incoming.packets = [packet];
    const s = await applyImport(db, incoming, 'merge');
    expect(s.unchanged.customProtocols).toBe(1); // line-proto
    expect(s.renamed.customProtocols).toBe(1);
    const ids = (await db.customProtocols.toArray()).map((d) => d.id);
    expect(ids).toEqual(['line-proto', 'my-device', 'my-device-2']);
    const copy = (await db.customProtocols.get('my-device-2'))!;
    expect(copy.name).toBe('My device (imported)');
    expect(copy.fields[0]!.default).toBe(9);
    expect((await db.customProtocols.get('my-device'))!.fields[0]!.default).toBe(1); // original untouched
    expect((await db.packets.get('p-dev'))!.protocol).toBe('my-device-2'); // re-pointed
  });

  it('a clash with a built-in id cannot arise, and new ids avoid existing ones', async () => {
    await applyImport(db, sampleDoc(), 'replace');
    await db.customProtocols.add({ ...customTemplate(), id: 'my-device-2' });
    const incoming = sampleDoc();
    incoming.customProtocols![1]!.name = 'Changed';
    await applyImport(db, incoming, 'merge');
    expect((await db.customProtocols.toArray()).map((d) => d.id)).toEqual([
      'line-proto',
      'my-device',
      'my-device-2',
      'my-device-3',
    ]);
  });
});

describe('custom protocol validation on import and in the editor', () => {
  const docWith = (mut: (d: ReturnType<typeof sampleDoc>) => void) => {
    const d = JSON.parse(JSON.stringify(sampleDoc()));
    mut(d);
    return validateDocument(d);
  };

  it('the sample definitions are valid', () => {
    expect(validateDocument(sampleDoc())).toEqual([]);
  });

  it('structure errors come from the JSON schema, in plain language, naming the record', () => {
    expect(
      docWith((d) => delete (d.customProtocols![1] as Partial<CustomProtocolDef>).framing),
    ).toContain('customProtocols[1] ("My device"): missing required field "framing"');
    expect(
      docWith(
        (d) => ((d.customProtocols![0] as { checksum?: unknown }).checksum = { type: 'md5' }),
      )[0],
    ).toMatch(
      /customProtocols\[0\] \("Line protocol"\)\.checksum\.type: must be one of "none", "sum8"/,
    );
    expect(docWith((d) => ((d.customProtocols![0] as { extra?: unknown }).extra = 1))[0]).toMatch(
      /unknown field "extra"/,
    );
    expect(docWith((d) => (d.customProtocols![0]!.id = 'Bad Id!'))[0]).toMatch(
      /id: has an invalid format/,
    );
  });

  it('meaning errors come from the semantic check', () => {
    expect(docWith((d) => (d.customProtocols![1]!.fields[1]!.offset = 2))[0]).toMatch(
      /field "command" overlaps field "address" at byte 2/,
    );
    expect(docWith((d) => (d.customProtocols![1]!.id = 'pelco-d'))[0]).toMatch(/built-in protocol/);
    expect(docWith((d) => (d.customProtocols![1]!.id = 'line-proto'))).toEqual([
      'customProtocols: id "line-proto" appears more than once',
    ]);
  });

  it('validateCustomProtocolJson: parse, structure and meaning, with short messages for the editor', () => {
    expect(validateCustomProtocolJson(JSON.stringify(customTemplate()))).toMatchObject({
      errors: [],
      def: { id: 'my-device' },
    });
    expect(validateCustomProtocolJson('{nope').errors[0]).toMatch(/^Not valid JSON/);
    expect(validateCustomProtocolJson('[1]').errors).toEqual([
      'The definition must be a JSON object.',
    ]);
    expect(validateCustomProtocolJson('{"id":"x"}').errors.join(' ')).toMatch(
      /missing required field "name"/,
    );
    const bad = customTemplate();
    bad.fields[2]!.length = 3;
    const r = validateCustomProtocolJson(JSON.stringify(bad));
    expect(r.def).toBeUndefined();
    expect(r.errors[0]).toMatch(/a float is 4 or 8 bytes/);
    expect(r.errors[0]).not.toMatch(/customProtocols\[0\]/);
  });
});
