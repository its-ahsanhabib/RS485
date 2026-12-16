import { OBJECT_TYPES } from '../../protocols/bacnet/apdu';
import { build, expectedResponseLength, parse } from '../../protocols/bacnet/ip';
import { concatBytes } from '../../util/hex';
import type { DiscoveryIO } from './bacnetDiscovery';

export interface DeviceObject {
  /** `analog-value`, or `object-type-N` for a type this toolkit has no name for. */
  type: string;
  typeNumber: number;
  instance: number;
  /** The object-name, when it could be read. */
  name?: string;
}

export interface ObjectListOptions {
  /** `a.b.c.d[:port]` of the device. Empty = the bridge default. */
  address: string;
  /** The Device object's instance number. */
  deviceInstance: number;
  /** Also read every object's name (one more request each). Default true. */
  withNames?: boolean;
  /** How long to wait for one answer before asking again. Default 2000. */
  timeoutMs?: number;
  /** Extra tries after the first one. Default 1. */
  retries?: number;
  signal?: AbortSignal;
  /** Called after each request that finishes work on an object, with the objects read so far. */
  onProgress?(done: number, total: number, objects: DeviceObject[]): void;
}

const TYPE_NUMBERS = new Map(Object.entries(OBJECT_TYPES).map(([n, name]) => [name, Number(n)]));

/** "analog-value,1" → its parts, or null. */
export function parseObjectId(text: unknown): Omit<DeviceObject, 'name'> | null {
  const m = /^(.+),(\d+)$/.exec(String(text ?? ''));
  if (!m) return null;
  const typeNumber =
    TYPE_NUMBERS.get(m[1]!) ?? Number(/^object-type-(\d+)$/.exec(m[1]!)?.[1] ?? NaN);
  if (!Number.isInteger(typeNumber)) return null;
  return { type: m[1]!, typeNumber, instance: Number(m[2]) };
}

const ERROR_CLASSES: Record<number, string> = {
  0: 'device',
  1: 'object',
  2: 'property',
  3: 'resources',
  4: 'security',
  5: 'services',
  6: 'vt',
  7: 'communication',
};
const ERROR_CODES: Record<number, string> = {
  2: 'configuration in progress',
  9: 'invalid data type',
  25: 'operational problem',
  27: 'read access denied',
  31: 'unknown object',
  32: 'unknown property',
  42: 'invalid array index',
  50: 'property is not an array',
};
const ABORT_REASONS: Record<number, string> = {
  0: 'other',
  1: 'buffer overflow',
  2: 'invalid APDU in this state',
  3: 'preempted by a higher priority task',
  4: 'segmentation not supported',
};

interface Answer {
  value?: string;
  error?: string;
}

/**
 * Read a device's object-list one element at a time (ReadProperty with an array index), so no answer is
 * ever larger than one object id and the device never needs segmentation. Element 0 is the count. Names are
 * read with a ReadProperty of object-name. Throws when the count can't be read; an object whose name can't
 * be read is just listed without one.
 */
export async function readObjectList(
  io: DiscoveryIO,
  opts: ObjectListOptions,
): Promise<DeviceObject[]> {
  const timeoutMs = opts.timeoutMs ?? 2000;
  const retries = opts.retries ?? 1;
  let invoke = Math.floor(Math.random() * 256);
  let buf: Uint8Array = new Uint8Array(0);
  let waiting: { id: number; resolve(a: Answer): void } | null = null;
  const wanted = opts.address.trim();

  const off = io.onRx((chunk) => {
    buf = concatBytes(buf, chunk.bytes);
    for (;;) {
      const need = expectedResponseLength(buf);
      if (need === null) return;
      if (need === 'unknown') {
        buf = new Uint8Array(0);
        return;
      }
      if (buf.length < need) return;
      const frame = buf.slice(0, need);
      buf = buf.slice(need);
      const p = parse(frame);
      if (!p.valid || p.fields.isResponse !== true || !waiting) continue;
      if (p.fields.invokeId !== waiting.id) continue;
      // answers from some other device are not ours (a port may be shared by many)
      if (wanted && !sameHost(wanted, String(p.fields.address))) continue;
      const w = waiting;
      waiting = null;
      if (p.fields.apduType === 'Complex-ACK') {
        w.resolve({ value: String(p.fields.value ?? '') });
      } else if (p.fields.apduType === 'Error') {
        const cls = Number(p.fields.errorClass);
        const code = Number(p.fields.errorCode);
        w.resolve({
          error: `the device answered with an error (${ERROR_CLASSES[cls] ?? `class ${cls}`}: ${ERROR_CODES[code] ?? `code ${code}`})`,
        });
      } else if (p.fields.apduType === 'Abort') {
        w.resolve({
          error: `the device aborted the request (${ABORT_REASONS[Number(p.fields.reason)] ?? `reason ${p.fields.reason}`})`,
        });
      } else if (p.fields.apduType === 'Reject') {
        w.resolve({ error: `the device rejected the request (reason ${p.fields.reason})` });
      } else {
        w.resolve({ error: 'unexpected answer' });
      }
    }
  });

  const aborted = () => {
    if (opts.signal?.aborted) throw new Error('Stopped');
  };

  /** One ReadProperty, asked again when no answer comes. */
  async function ask(fields: Record<string, unknown>): Promise<Answer> {
    for (let attempt = 0; attempt <= retries; attempt++) {
      aborted();
      const id = invoke++ & 0xff;
      const answer = new Promise<Answer>((resolve) => {
        waiting = { id, resolve };
      });
      await io.send(
        build({
          message: 7,
          address: opts.address,
          objectType: 8,
          objectInstance: opts.deviceInstance,
          invokeId: id,
          ...fields,
        }),
      );
      let timer: ReturnType<typeof setTimeout> | undefined;
      let onAbort: (() => void) | undefined;
      const result = await Promise.race([
        answer,
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), timeoutMs);
        }),
        new Promise<null>((resolve) => {
          onAbort = () => resolve(null);
          opts.signal?.addEventListener('abort', onAbort, { once: true });
        }),
      ]);
      clearTimeout(timer);
      if (onAbort) opts.signal?.removeEventListener('abort', onAbort);
      waiting = null;
      aborted();
      if (result) return result;
    }
    return { error: 'no answer (is the address right, and is the device reachable?)' };
  }

  try {
    const count = await ask({ property: 76, arrayIndex: 0 });
    const n = Number(count.value);
    if (count.error || !Number.isInteger(n) || n < 0) {
      throw new Error(`Could not read the object count: ${count.error ?? `got "${count.value}"`}`);
    }
    const objects: DeviceObject[] = [];
    const total = n * (opts.withNames === false ? 1 : 2);
    let done = 0;
    for (let i = 1; i <= n; i++) {
      const a = await ask({ property: 76, arrayIndex: i });
      const id = a.error ? null : parseObjectId(a.value);
      if (!id) {
        throw new Error(`Could not read object ${i} of ${n}: ${a.error ?? `got "${a.value}"`}`);
      }
      objects.push(id);
      opts.onProgress?.(++done, total, objects);
    }
    if (opts.withNames !== false) {
      for (const o of objects) {
        const a = await ask({ objectType: o.typeNumber, objectInstance: o.instance, property: 77 });
        if (!a.error) {
          try {
            const name: unknown = JSON.parse(a.value ?? '');
            if (typeof name === 'string') o.name = name;
          } catch {
            /* not a string: leave the name out */
          }
        }
        opts.onProgress?.(++done, total, objects);
      }
    }
    return objects;
  } finally {
    off();
  }
}

/** `a.b.c.d` and `a.b.c.d:47808` name the same host (47808 is the default port). */
function sameHost(a: string, b: string): boolean {
  const norm = (t: string) => (/:\d+$/.test(t) ? t : `${t}:47808`);
  return norm(a) === norm(b);
}
