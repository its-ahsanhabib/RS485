import type { BusSettings } from '../transport/types';

/** A named run of bytes inside a frame; drives hover highlighting and the field legend. */
export interface FieldSpan {
  /** Inclusive start, exclusive end (byte offsets). */
  start: number;
  end: number;
  name: string;
  /** Human-readable value, e.g. `3 (Read Holding Registers)`. */
  value: string;
}

export type FrameKind = 'request' | 'response' | 'exception' | 'unknown';

export interface ParsedFrame {
  /** Structurally valid AND integrity (CRC/LRC) ok. */
  valid: boolean;
  integrityOk: boolean;
  /** Why the frame is invalid. Always set when `valid` is false. */
  reason?: string;
  kind: FrameKind;
  /** One-line description for tables and toasts. */
  summary: string;
  /** Decoded fields. Request fields use the same names as the builder form. */
  fields: Record<string, unknown>;
  spans: FieldSpan[];
}

export interface ParseContext {
  /** What the caller knows about the frame; `unknown` triggers a length/FC heuristic. */
  direction?: 'request' | 'response' | 'unknown';
  /** The matching request: lets a response inherit start address and bit count. */
  request?: ParsedFrame | null;
  bus?: BusSettings;
}

export type ShowWhen = Record<string, number[] | { not: number[] }>;

export interface PropSchema {
  type: 'integer' | 'number' | 'string' | 'boolean';
  title?: string;
  description?: string;
  minimum?: number;
  maximum?: number;
  default?: number | string | boolean;
  /** Dropdown of well-known values. Integers may still be typed freely ("Other…"). */
  'x-options'?: Array<{ value: number; label: string }>;
  /** How a string is edited and parsed. */
  'x-format'?: 'hex' | 'u16list' | 'bitlist';
  /** Only show (and require) this field when another field has one of these values. */
  'x-showWhen'?: ShowWhen;
  'x-placeholder'?: string;
  /** Longest text accepted for a string. */
  maxLength?: number;
}

/** The JSON-Schema subset the builder form understands. See docs/PROTOCOL_PLUGINS.md. */
export interface FieldsSchema {
  type: 'object';
  properties: Record<string, PropSchema>;
}

export interface ProtocolPlugin {
  id: string;
  label: string;
  framing: 'gap' | 'delimiter' | 'fixed';
  fieldsSchema: FieldsSchema;
  /** Build a complete frame including checksum. Throws (FieldError for a bad field) on invalid input. */
  build(fields: Record<string, unknown>): Uint8Array;
  /** Never throws: malformed input yields `valid: false` with a reason. */
  parse(frame: Uint8Array, ctx?: ParseContext): ParsedFrame;
  checkIntegrity(frame: Uint8Array): boolean;
  /** Does `res` answer `req`? */
  pair?(req: ParsedFrame, res: ParsedFrame): boolean;
  /**
   * Does this request get an answer? `false` for one-way protocols (Pelco) and broadcasts: the
   * exchange sends it and does not wait. Default: yes.
   */
  expectsResponse?(req: ParsedFrame): boolean;
  /** Silence that separates two frames on the bus. */
  gapThresholdMs?(bus: BusSettings): number;
  /**
   * Master side: how long the response in `buf` will be, once enough bytes have arrived.
   * `null` = need more bytes; `'unknown'` = cannot tell, fall back to a silence gap.
   */
  expectedResponseLength?(buf: Uint8Array): number | null | 'unknown';
}

/** A field that failed validation in `build`, so the form can mark the right input. */
export class FieldError extends Error {
  constructor(
    readonly field: string,
    message: string,
  ) {
    super(message);
    this.name = 'FieldError';
  }
}
