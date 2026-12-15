import { parseHex, formatHex } from '../util/hex';
import type { FieldsSchema, PropSchema } from './types';

/** What the form inputs hold: text for everything except booleans. */
export type RawFields = Record<string, string | boolean>;

export interface CoerceResult {
  /** Typed, JSON-serialisable values of the visible, valid fields. */
  fields: Record<string, unknown>;
  /** Field name → message. Only visible fields can have errors. */
  errors: Record<string, string>;
  /** Names of the fields to show, in schema order. */
  visible: string[];
}

/** Decimal or 0x-hex integer. Returns null if the text is not an integer. */
export function parseInteger(text: string): number | null {
  const t = text.trim();
  if (/^[-+]?\d+$/.test(t)) return Number(t);
  if (/^0x[0-9a-f]+$/i.test(t)) return parseInt(t, 16);
  return null;
}

/** List of 16-bit values (decimal or 0x). Negatives down to -32768 are accepted. */
export function parseU16List(text: string): { values: number[]; error: string | null } {
  const tokens = text.split(/[\s,;]+/).filter(Boolean);
  const values: number[] = [];
  for (const tok of tokens) {
    const n = parseInteger(tok);
    if (n === null) return { values: [], error: `"${tok}" is not a number` };
    if (n < -32768 || n > 65535) return { values: [], error: `${tok} does not fit in 16 bits` };
    values.push(n);
  }
  return { values, error: null };
}

/** Bits as `1 0 1 1`, `1,0,1,1` or `1011`. */
export function parseBitList(text: string): { values: boolean[]; error: string | null } {
  const values: boolean[] = [];
  for (const ch of text) {
    if (/[\s,;]/.test(ch)) continue;
    if (ch !== '0' && ch !== '1') return { values: [], error: `"${ch}" is not 0 or 1` };
    values.push(ch === '1');
  }
  return { values, error: null };
}

export function isVisible(prop: PropSchema, values: Record<string, unknown>): boolean {
  const cond = prop['x-showWhen'];
  if (!cond) return true;
  for (const [key, rule] of Object.entries(cond)) {
    const v = values[key];
    if (Array.isArray(rule)) {
      if (typeof v !== 'number' || !rule.includes(v)) return false;
    } else if (typeof v === 'number' && rule.not.includes(v)) {
      return false;
    } else if (typeof v !== 'number') {
      return false; // an unparsable controlling field hides dependents until it is fixed
    }
  }
  return true;
}

export function defaultRaw(schema: FieldsSchema): RawFields {
  const raw: RawFields = {};
  for (const [name, p] of Object.entries(schema.properties)) {
    if (p.type === 'boolean') raw[name] = p.default === true;
    else raw[name] = p.default === undefined ? '' : String(p.default);
  }
  return raw;
}

/** Fill the form from saved typed `fields` (e.g. a packet from the library). */
export function rawFromFields(schema: FieldsSchema, fields: Record<string, unknown>): RawFields {
  const raw = defaultRaw(schema);
  for (const [name, p] of Object.entries(schema.properties)) {
    const v = fields[name];
    if (v === undefined) continue;
    if (p.type === 'boolean') raw[name] = v === true;
    else if (Array.isArray(v)) {
      raw[name] =
        p['x-format'] === 'bitlist'
          ? v.map((b) => (b ? '1' : '0')).join(' ')
          : v.map((n) => String(n)).join(', ');
    } else raw[name] = String(v);
  }
  return raw;
}

/** Parse and validate the form against the schema. Never throws. */
export function coerceFields(schema: FieldsSchema, raw: RawFields): CoerceResult {
  const fields: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  const visible: string[] = [];

  for (const [name, p] of Object.entries(schema.properties)) {
    if (!isVisible(p, fields)) continue;
    visible.push(name);
    const text = raw[name];

    if (p.type === 'boolean') {
      fields[name] = text === true;
      continue;
    }
    const s = typeof text === 'string' ? text : '';

    if (p.type === 'integer') {
      if (s.trim() === '') {
        errors[name] = 'Required';
        continue;
      }
      const n = parseInteger(s);
      if (n === null) {
        errors[name] = 'Enter a whole number (decimal or 0x hex)';
      } else if (
        (p.minimum !== undefined && n < p.minimum) ||
        (p.maximum !== undefined && n > p.maximum)
      ) {
        errors[name] = `Must be between ${p.minimum ?? '−∞'} and ${p.maximum ?? '∞'}`;
      } else fields[name] = n;
      continue;
    }

    if (p.type === 'number') {
      const t = s.trim();
      if (t === '') {
        errors[name] = 'Required';
        continue;
      }
      const n = /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t) ? Number(t) : NaN;
      if (!Number.isFinite(n)) errors[name] = 'Enter a number';
      else if (
        (p.minimum !== undefined && n < p.minimum) ||
        (p.maximum !== undefined && n > p.maximum)
      ) {
        errors[name] = `Must be between ${p.minimum ?? '−∞'} and ${p.maximum ?? '∞'}`;
      } else fields[name] = n;
      continue;
    }

    // string
    const fmt = p['x-format'];
    if (fmt === 'u16list') {
      const r = parseU16List(s);
      if (r.error) errors[name] = r.error;
      else if (r.values.length === 0) errors[name] = 'Enter at least one value';
      else fields[name] = r.values;
    } else if (fmt === 'bitlist') {
      const r = parseBitList(s);
      if (r.error) errors[name] = r.error;
      else if (r.values.length === 0) errors[name] = 'Enter at least one bit';
      else fields[name] = r.values;
    } else if (fmt === 'hex') {
      const r = parseHex(s);
      if (r.error) errors[name] = r.error;
      else fields[name] = formatHex(r.bytes); // normalised, JSON-friendly
    } else if (p.maxLength !== undefined && new TextEncoder().encode(s).length > p.maxLength) {
      errors[name] = `At most ${p.maxLength} characters`;
    } else {
      fields[name] = s;
    }
  }
  return { fields, errors, visible };
}
