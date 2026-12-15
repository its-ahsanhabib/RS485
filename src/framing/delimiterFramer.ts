/** Index of `needle` in `hay` at or after `from`, or -1. */
export function indexOfBytes(hay: Uint8Array, needle: Uint8Array, from = 0): number {
  if (needle.length === 0) return from <= hay.length ? from : -1;
  outer: for (let i = Math.max(0, from); i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

export interface Delimiters {
  /** Frame start marker (e.g. `:`). Omit for protocols that only have an end marker. */
  start?: Uint8Array;
  /** Frame end marker (e.g. CR LF). */
  end: Uint8Array;
}

/**
 * Find the first complete frame in `buf`: from a start marker to the next end marker. If a second
 * start marker appears before the end, the earlier one was cut short and the later one is used.
 * Returns the frame's offset and length, or null while no complete frame is present.
 */
export function findDelimitedFrame(
  buf: Uint8Array,
  d: Delimiters,
): { offset: number; length: number } | null {
  let from = 0;
  let offset = 0;
  if (d.start) {
    offset = indexOfBytes(buf, d.start);
    if (offset < 0) return null;
    from = offset + d.start.length;
    for (;;) {
      const next = indexOfBytes(buf, d.start, from);
      const end = indexOfBytes(buf, d.end, from);
      if (next >= 0 && (end < 0 || next < end)) {
        offset = next; // a new frame started before this one ended: resync on it
        from = next + d.start.length;
        continue;
      }
      if (end < 0) return null;
      return { offset, length: end + d.end.length - offset };
    }
  }
  const end = indexOfBytes(buf, d.end, 0);
  return end < 0 ? null : { offset: 0, length: end + d.end.length };
}

export interface DelimiterFramerOptions extends Delimiters {
  onFrame: (frame: Uint8Array) => void;
  /** Bytes that belong to no frame (noise before a start marker, or an overlong run). */
  onGarbage?: (bytes: Uint8Array) => void;
  /** A frame that exceeds this without an end marker is abandoned. */
  maxLength?: number;
}

/**
 * Streaming framer for protocols delimited by markers (Modbus ASCII: `:` … CR LF). Chunks may
 * split a frame anywhere, even inside a marker; bytes outside frames are reported, not lost.
 */
export class DelimiterFramer {
  private buf: Uint8Array = new Uint8Array(0);
  private readonly maxLength: number;

  constructor(private opts: DelimiterFramerOptions) {
    this.maxLength = opts.maxLength ?? 1024;
  }

  get pending(): number {
    return this.buf.length;
  }

  push(bytes: Uint8Array): void {
    const joined = new Uint8Array(this.buf.length + bytes.length);
    joined.set(this.buf, 0);
    joined.set(bytes, this.buf.length);
    this.buf = joined;
    for (;;) {
      const f = findDelimitedFrame(this.buf, this.opts);
      if (!f) break;
      if (f.offset > 0) this.opts.onGarbage?.(this.buf.slice(0, f.offset));
      this.opts.onFrame(this.buf.slice(f.offset, f.offset + f.length));
      this.buf = this.buf.slice(f.offset + f.length);
    }
    this.trim();
  }

  reset(): void {
    this.buf = new Uint8Array(0);
  }

  /** Drop what can never become part of a frame, keeping a possible partial start marker. */
  private trim(): void {
    const { start } = this.opts;
    if (start) {
      const i = indexOfBytes(this.buf, start);
      if (i < 0) {
        const keep = Math.min(this.buf.length, start.length - 1);
        if (this.buf.length > keep)
          this.opts.onGarbage?.(this.buf.slice(0, this.buf.length - keep));
        this.buf = this.buf.slice(this.buf.length - keep);
      } else if (i > 0) {
        this.opts.onGarbage?.(this.buf.slice(0, i));
        this.buf = this.buf.slice(i);
      }
    }
    if (this.buf.length > this.maxLength) {
      this.opts.onGarbage?.(this.buf);
      this.buf = new Uint8Array(0);
    }
  }
}
