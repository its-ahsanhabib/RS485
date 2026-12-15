import Ajv, { type ErrorObject } from 'ajv';
import addFormatsModule from 'ajv-formats';
import schema from '../schema/rs485kit.schema.json';
import type { RS485DB } from './db';
import { loadCapture, saveCapture } from './repo';
import { newId } from '../util/id';
import { BUILTIN_IDS, validateCustomDefinition, type CustomProtocolDef } from '../protocols/custom';
import type { BusSettings } from '../transport/types';
import {
  CURRENT_VERSION,
  SCHEMA_ID,
  SECTIONS,
  type Capture,
  type Packet,
  type PollJob,
  type RegisterMap,
  type Rs485Doc,
  type Section,
} from './types';

// ---- validation ------------------------------------------------------------------------------

type AddFormats = (ajv: Ajv) => Ajv;
const addFormats = ((addFormatsModule as unknown as { default?: AddFormats }).default ??
  addFormatsModule) as unknown as AddFormats;

const ajv = addFormats(new Ajv({ allErrors: true, strict: true, allowUnionTypes: true }));
const validateSchema = ajv.compile(schema);

const MAX_REPORTED_ERRORS = 20;

/** `/packets/2/hex` → `packets[2].hex` */
function prettyPath(instancePath: string): string {
  return instancePath
    .split('/')
    .filter(Boolean)
    .map((seg) => seg.replace(/~1/g, '/').replace(/~0/g, '~'))
    .reduce((acc, seg) => (/^\d+$/.test(seg) ? `${acc}[${seg}]` : acc ? `${acc}.${seg}` : seg), '');
}

function describeError(e: ErrorObject, doc: unknown): string {
  const path = prettyPath(e.instancePath);
  // Name the record so the user can find it: packets[2] ("Read meter").hex
  let where = path || 'The file';
  const m = /^(\w+\[\d+\])(.*)$/.exec(path);
  if (m) {
    const sec = /^(\w+)\[(\d+)\]/.exec(m[1]!)!;
    const rec = (doc as Record<string, unknown[]> | null)?.[sec[1]!]?.[Number(sec[2])] as
      { name?: unknown } | undefined;
    if (rec && typeof rec.name === 'string' && rec.name) where = `${m[1]} ("${rec.name}")${m[2]}`;
  }
  const p = e.params as Record<string, unknown>;
  switch (e.keyword) {
    case 'required':
      return `${where}: missing required field "${String(p.missingProperty)}"`;
    case 'additionalProperties':
      return `${where}: unknown field "${String(p.additionalProperty)}"`;
    case 'enum':
      return `${where}: must be one of ${(p.allowedValues as unknown[]).map((v) => JSON.stringify(v)).join(', ')}`;
    case 'const':
      return `${where}: must be ${JSON.stringify(p.allowedValue)}`;
    case 'type':
      return `${where}: must be ${Array.isArray(p.type) ? p.type.join(' or ') : String(p.type)}`;
    case 'pattern':
      return /hex$/.test(path)
        ? `${where}: not valid hex bytes (expected e.g. "01 03 00 00 00 0A C5 CD")`
        : `${where}: has an invalid format`;
    case 'format':
      return `${where}: not a valid ${String(p.format)} (e.g. 2026-12-15T13:50:00Z)`;
    case 'minimum':
      return `${where}: must be at least ${String(p.limit)}`;
    case 'maximum':
      return `${where}: must be at most ${String(p.limit)}`;
    case 'minLength':
      return `${where}: must not be empty`;
    default:
      return `${where}: ${e.message ?? 'is invalid'}`;
  }
}

/** Human-readable problems with `doc` (empty array = valid). Never throws. */
export function validateDocument(doc: unknown): string[] {
  const problems: string[] = [];
  if (!validateSchema(doc)) {
    const seen = new Set<string>();
    for (const e of validateSchema.errors ?? []) {
      const msg = describeError(e, doc);
      if (!seen.has(msg)) {
        seen.add(msg);
        problems.push(msg);
      }
    }
  }
  if (problems.length === 0) problems.push(...duplicateIdProblems(doc as Rs485Doc));
  if (problems.length === 0) {
    ((doc as Rs485Doc).customProtocols ?? []).forEach((def, i) => {
      for (const msg of validateCustomDefinition(def))
        problems.push(`customProtocols[${i}] ("${def.name}"): ${msg}`);
    });
  }
  if (problems.length > MAX_REPORTED_ERRORS) {
    const extra = problems.length - MAX_REPORTED_ERRORS;
    problems.length = MAX_REPORTED_ERRORS;
    problems.push(`…and ${extra} more problem${extra === 1 ? '' : 's'}`);
  }
  return problems;
}

function duplicateIdProblems(doc: Rs485Doc): string[] {
  const out: string[] = [];
  for (const s of SECTIONS) {
    const seen = new Set<string>();
    for (const r of (doc[s] ?? []) as Array<{ id: string }>) {
      if (seen.has(r.id)) out.push(`${s}: id "${r.id}" appears more than once`);
      seen.add(r.id);
    }
  }
  return out;
}

// ---- versions and migration ------------------------------------------------------------------

/** `MIGRATIONS[n]` turns a version-n document into version n+1 (and sets its `schema` string). */
export type Migration = (doc: Record<string, unknown>) => Record<string, unknown>;
export const MIGRATIONS: Record<number, Migration> = {
  // rs485kit/1 → 2: the format only gained an optional `customProtocols` section, so a version-1
  // document is already a valid version-2 document once it is stamped (done by migrateDocument).
  1: (doc) => ({ ...doc }),
};

export function migrateDocument(
  doc: Record<string, unknown>,
  from: number,
  to: number = CURRENT_VERSION,
  migrations: Record<number, Migration> = MIGRATIONS,
): Record<string, unknown> {
  let cur = doc;
  for (let v = from; v < to; v++) {
    const step = migrations[v];
    if (!step) throw new Error(`No migration from rs485kit/${v} to rs485kit/${v + 1}`);
    cur = { ...step(cur), schema: `rs485kit/${v + 1}` };
  }
  return cur;
}

export type ParseResult =
  { ok: true; doc: Rs485Doc; migratedFrom: number | null } | { ok: false; errors: string[] };

/** Parse and validate the text of an import file. Never throws. */
export function parseImport(
  text: string,
  migrations: Record<number, Migration> = MIGRATIONS,
): ParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { ok: false, errors: [`Not valid JSON: ${e instanceof Error ? e.message : String(e)}`] };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['The file must contain a JSON object.'] };
  }
  const obj = raw as Record<string, unknown>;
  const m = typeof obj.schema === 'string' ? /^rs485kit\/(\d+)$/.exec(obj.schema) : null;
  if (!m) {
    return {
      ok: false,
      errors: [`Not an RS485 Toolkit file: expected "schema": "${SCHEMA_ID}" at the top level.`],
    };
  }
  const version = Number(m[1]);
  if (version > CURRENT_VERSION) {
    return {
      ok: false,
      errors: [
        `This file uses format rs485kit/${version}, which is newer than this app understands (rs485kit/${CURRENT_VERSION}). Update the app and try again.`,
      ],
    };
  }
  let doc = obj;
  if (version < CURRENT_VERSION) {
    try {
      doc = migrateDocument(obj, version, CURRENT_VERSION, migrations);
    } catch (e) {
      return { ok: false, errors: [e instanceof Error ? e.message : String(e)] };
    }
  }
  const problems = validateDocument(doc);
  if (problems.length) return { ok: false, errors: problems };
  return {
    ok: true,
    doc: doc as unknown as Rs485Doc,
    migratedFrom: version < CURRENT_VERSION ? version : null,
  };
}

// ---- export ----------------------------------------------------------------------------------

/** Which records to export: `'all'` or a list of ids per section. A missing section is left out. */
export type ExportSelection = Partial<Record<Section, 'all' | string[]>>;
export const EXPORT_ALL: ExportSelection = {
  packets: 'all',
  registerMaps: 'all',
  pollJobs: 'all',
  captures: 'all',
  customProtocols: 'all',
};

export interface ExportOptions {
  bus?: BusSettings;
  now?: () => Date;
}

export async function buildExport(
  db: RS485DB,
  selection: ExportSelection = EXPORT_ALL,
  opts: ExportOptions = {},
): Promise<Rs485Doc> {
  const doc: Rs485Doc = {
    schema: SCHEMA_ID,
    exportedAt: (opts.now?.() ?? new Date()).toISOString(),
  };
  if (opts.bus) doc.bus = { ...opts.bus };

  const pick = async <T extends { id: string }>(
    sel: 'all' | string[] | undefined,
    all: () => Promise<T[]>,
    byIds: (ids: string[]) => Promise<(T | undefined)[]>,
  ): Promise<T[] | undefined> => {
    if (sel === undefined) return undefined;
    if (sel === 'all') return all();
    return (await byIds(sel)).filter((x): x is T => x !== undefined);
  };

  doc.packets = await pick(
    selection.packets,
    () => db.packets.toArray(),
    (ids) => db.packets.bulkGet(ids),
  );
  doc.registerMaps = await pick(
    selection.registerMaps,
    () => db.registerMaps.toArray(),
    (ids) => db.registerMaps.bulkGet(ids),
  );
  doc.pollJobs = await pick(
    selection.pollJobs,
    () => db.pollJobs.toArray(),
    (ids) => db.pollJobs.bulkGet(ids),
  );

  doc.customProtocols = await pick(
    selection.customProtocols,
    () => db.customProtocols.toArray(),
    (ids) => db.customProtocols.bulkGet(ids),
  );

  const capSel = selection.captures;
  if (capSel !== undefined) {
    const ids =
      capSel === 'all' ? ((await db.captures.toCollection().primaryKeys()) as string[]) : capSel;
    const caps: Capture[] = [];
    for (const id of ids) {
      const c = await loadCapture(db, id);
      if (c) caps.push(c);
    }
    doc.captures = caps;
  }
  for (const s of SECTIONS) if (doc[s] === undefined) delete doc[s];
  return doc;
}

export function serializeDocument(doc: Rs485Doc): string {
  return JSON.stringify(doc, null, 2) + '\n';
}

// ---- import ----------------------------------------------------------------------------------

export type ImportMode = 'merge' | 'replace';
export type Counts = Record<Section, number>;
const zero = (): Counts => ({
  packets: 0,
  registerMaps: 0,
  pollJobs: 0,
  captures: 0,
  customProtocols: 0,
});

export interface ImportSummary {
  mode: ImportMode;
  /** Records stored (new, or copies with a fresh id). */
  added: Counts;
  /** Merge only: same id and identical content already present, so nothing was added. */
  unchanged: Counts;
  /** Merge only: same id but different content, stored as a copy under a new id. */
  renamed: Counts;
  /** Replace only: records removed first. */
  removed: Counts;
}

/** JSON with sorted keys, so two records compare equal regardless of key order. */
export function stableStringify(v: unknown): string {
  return JSON.stringify(v, (_k, val: unknown) =>
    val && typeof val === 'object' && !Array.isArray(val)
      ? Object.fromEntries(
          Object.entries(val as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : val,
  );
}

/**
 * Apply a validated document in one transaction (all or nothing).
 *
 * - `merge`: add records; a record whose id already exists is skipped if identical, otherwise
 *   stored as a copy under a new id. Poll jobs follow their register map to its new id.
 * - `replace`: for every section present in the file, delete what is stored and store the file's
 *   records. Sections missing from the file are left alone.
 */
export async function applyImport(
  db: RS485DB,
  doc: Rs485Doc,
  mode: ImportMode,
): Promise<ImportSummary> {
  const summary: ImportSummary = {
    mode,
    added: zero(),
    unchanged: zero(),
    renamed: zero(),
    removed: zero(),
  };

  await db.transaction('rw', db.dataTables, async () => {
    if (mode === 'replace') {
      if (doc.packets) {
        summary.removed.packets = await db.packets.count();
        await db.packets.clear();
      }
      if (doc.registerMaps) {
        summary.removed.registerMaps = await db.registerMaps.count();
        await db.registerMaps.clear();
      }
      if (doc.pollJobs) {
        summary.removed.pollJobs = await db.pollJobs.count();
        await db.pollJobs.clear();
      }
      if (doc.captures) {
        summary.removed.captures = await db.captures.count();
        await db.captures.clear();
        await db.captureFrames.clear();
      }
      if (doc.customProtocols) {
        summary.removed.customProtocols = await db.customProtocols.count();
        await db.customProtocols.clear();
      }
    }

    // Custom protocols first: a protocol's id is what packets refer to. If an incoming definition
    // clashes with a different stored one it is added under a new id, and the packets of this same
    // file are re-pointed at it, so they keep using the definition they were exported with.
    const protoRemap = new Map<string, string>();
    const taken = new Set<string>([
      ...BUILTIN_IDS,
      ...(doc.customProtocols ?? []).map((d) => d.id),
    ]);
    for (const def of doc.customProtocols ?? []) {
      const existing = mode === 'merge' ? await db.customProtocols.get(def.id) : undefined;
      if (!existing) {
        await db.customProtocols.add(structuredClone(def));
        summary.added.customProtocols++;
      } else if (stableStringify(existing) === stableStringify(def)) {
        summary.unchanged.customProtocols++;
      } else {
        let n = 2;
        let id = `${def.id}-${n}`;
        while (taken.has(id) || (await db.customProtocols.get(id))) id = `${def.id}-${++n}`;
        taken.add(id);
        await db.customProtocols.add({
          ...structuredClone(def),
          id,
          name: `${def.name} (imported)`,
        });
        protoRemap.set(def.id, id);
        summary.renamed.customProtocols++;
        summary.added.customProtocols++;
      }
    }

    const mapIdRemap = new Map<string, string>();

    // generic id-conflict handling for plain tables
    const mergeTable = async <T extends { id: string }>(
      section: Section,
      records: T[] | undefined,
      get: (id: string) => Promise<T | undefined>,
      add: (r: T) => Promise<unknown>,
      onRename?: (oldId: string, newId: string) => void,
    ) => {
      for (const rec of records ?? []) {
        const existing = mode === 'merge' ? await get(rec.id) : undefined;
        if (existing) {
          if (stableStringify(existing) === stableStringify(rec)) {
            summary.unchanged[section]++;
            continue;
          }
          const copy = { ...structuredClone(rec), id: newId() };
          await add(copy);
          onRename?.(rec.id, copy.id);
          summary.renamed[section]++;
          summary.added[section]++;
        } else {
          await add(structuredClone(rec));
          summary.added[section]++;
        }
      }
    };

    const incomingPackets = (doc.packets ?? []).map((p) =>
      protoRemap.has(p.protocol) ? { ...p, protocol: protoRemap.get(p.protocol)! } : p,
    );
    await mergeTable<Packet>(
      'packets',
      incomingPackets,
      (id) => db.packets.get(id),
      (r) => db.packets.add(r),
    );
    await mergeTable<RegisterMap>(
      'registerMaps',
      doc.registerMaps,
      (id) => db.registerMaps.get(id),
      (r) => db.registerMaps.add(r),
      (o, n) => mapIdRemap.set(o, n),
    );
    const jobs = (doc.pollJobs ?? []).map((j) =>
      j.registerMapId && mapIdRemap.has(j.registerMapId)
        ? { ...j, registerMapId: mapIdRemap.get(j.registerMapId)! }
        : j,
    );
    await mergeTable<PollJob>(
      'pollJobs',
      jobs,
      (id) => db.pollJobs.get(id),
      (r) => db.pollJobs.add(r),
    );

    for (const cap of doc.captures ?? []) {
      const existing = mode === 'merge' ? await loadCapture(db, cap.id) : undefined;
      if (existing) {
        if (stableStringify(existing) === stableStringify(cap)) {
          summary.unchanged.captures++;
          continue;
        }
        await saveCapture(db, { ...structuredClone(cap), id: newId() });
        summary.renamed.captures++;
      } else {
        await saveCapture(db, structuredClone(cap));
      }
      summary.added.captures++;
    }
  });
  return summary;
}

export function countRecords(doc: Rs485Doc): Counts {
  return {
    packets: doc.packets?.length ?? 0,
    registerMaps: doc.registerMaps?.length ?? 0,
    pollJobs: doc.pollJobs?.length ?? 0,
    captures: doc.captures?.length ?? 0,
    customProtocols: doc.customProtocols?.length ?? 0,
  };
}

/**
 * Check the text of a single custom-protocol definition (what the editor holds). Returns the
 * parsed definition when it is fine, otherwise plain-language problems. Never throws.
 */
export function validateCustomProtocolJson(text: string): {
  def?: CustomProtocolDef;
  errors: string[];
} {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { errors: [`Not valid JSON: ${e instanceof Error ? e.message : String(e)}`] };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return { errors: ['The definition must be a JSON object.'] };
  const errors = validateDocument({ schema: SCHEMA_ID, customProtocols: [raw] }).map((m) =>
    m.replace(/^customProtocols\[0\](?: \("[^"]*"\))?\.?:?\s*/, '').replace(/^\./, ''),
  );
  return errors.length ? { errors } : { def: raw as CustomProtocolDef, errors: [] };
}
