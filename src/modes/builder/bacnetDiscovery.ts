import { build, expectedResponseLength, parse } from '../../protocols/bacnet/ip';
import { concatBytes } from '../../util/hex';

export interface DiscoveredDevice {
  /** `a.b.c.d:port` the I-Am came from. */
  address: string;
  instance: number;
  vendorId: number;
  maxApdu: number;
}

export interface DiscoveryIO {
  send(bytes: Uint8Array): Promise<void>;
  onRx(cb: (chunk: { bytes: Uint8Array }) => void): () => void;
}

export interface DiscoveryOptions {
  /** How long to keep listening for I-Am answers. */
  waitMs?: number;
  /** Only devices with an instance in this range answer. */
  lowLimit?: number;
  highLimit?: number;
  /** Where to send the Who-Is (`a.b.c.d[:port]`); empty = the bridge default (the broadcast address). */
  address?: string;
  signal?: AbortSignal;
  /** Called each time a new device is heard. */
  onDevice?(d: DiscoveredDevice): void;
}

/** Pull `{ instance }` out of the decoded "device,1001" text of an I-Am. */
const instanceOf = (device: unknown): number | null => {
  const m = /,(\d+)$/.exec(String(device ?? ''));
  return m ? Number(m[1]) : null;
};

/**
 * Send a Who-Is and collect the I-Am answers for a while. Datagrams are cut out of the received bytes by
 * their BVLC length, so it works however the transport chops them. Never throws on junk.
 */
export async function discoverDevices(
  io: DiscoveryIO,
  opts: DiscoveryOptions = {},
): Promise<DiscoveredDevice[]> {
  const found = new Map<string, DiscoveredDevice>();
  let buf: Uint8Array = new Uint8Array(0);
  const ranged = opts.lowLimit !== undefined || opts.highLimit !== undefined;
  const off = io.onRx((chunk) => {
    buf = concatBytes(buf, chunk.bytes);
    for (;;) {
      const need = expectedResponseLength(buf);
      if (need === null) return;
      if (need === 'unknown') {
        buf = new Uint8Array(0); // not BACnet/IP: throw it away
        return;
      }
      if (buf.length < need) return;
      const frame = buf.slice(0, need);
      buf = buf.slice(need);
      const p = parse(frame);
      if (!p.valid || p.fields.service !== 'I-Am') continue;
      const instance = instanceOf(p.fields.device);
      if (instance === null) continue;
      const key = `${p.fields.address}#${instance}`;
      if (found.has(key)) continue;
      const d: DiscoveredDevice = {
        address: String(p.fields.address),
        instance,
        vendorId: Number(p.fields.vendorId ?? 0),
        maxApdu: Number(p.fields.maxApdu ?? 0),
      };
      found.set(key, d);
      opts.onDevice?.(d);
    }
  });
  try {
    await io.send(
      build({
        message: ranged ? 5 : 4,
        address: opts.address ?? '',
        lowLimit: opts.lowLimit ?? 0,
        highLimit: opts.highLimit ?? 4194303,
      }),
    );
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, opts.waitMs ?? 3000);
      opts.signal?.addEventListener(
        'abort',
        () => {
          clearTimeout(t);
          resolve();
        },
        { once: true },
      );
    });
  } finally {
    off();
  }
  return [...found.values()].sort((a, b) => a.instance - b.instance);
}
