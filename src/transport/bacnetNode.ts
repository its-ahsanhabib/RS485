import {
  appEnumerated,
  appObjectId,
  appReal,
  appUnsigned,
  ctxObjectId,
  ctxUnsigned,
  makeObjectId,
  parseApdu,
  parseNpdu,
  readTag,
} from '../protocols/bacnet/apdu';
import { buildMstpFrame, parseMstpFrame } from '../protocols/bacnet/mstp';

export interface BacnetNodeOptions {
  /** This node's MAC address (0–254). Default 5. */
  mac?: number;
  deviceInstance?: number;
  vendorId?: number;
  name?: string;
}

const GLOBAL_NPDU = [0x01, 0x20, 0xff, 0xff, 0x00, 0xff];

/**
 * An experimental MS/TP node, for the Demo port and for trying the toolkit on a real bus. It does
 * NOT take part in token passing. It answers only what the standard lets a node answer without
 * holding the token, which is a reply to a frame addressed to it: Poll For Master, Test Request,
 * and ReadProperty (a Device object plus one Analog Value). A Who-Is is remembered and answered with
 * an I-Am the next time the token is passed to it (it then hands the token straight back).
 */
export class BacnetNode {
  readonly mac: number;
  readonly deviceInstance: number;
  private readonly vendorId: number;
  private readonly name: string;
  private queue: Uint8Array[] = [];
  /** The objects besides the Device, by object id: their name and present value. */
  private readonly objects = new Map<number, { name: string; present: number[] }>([
    [makeObjectId(2, 1), { name: 'Room temperature', present: appReal(21.5) }],
    [makeObjectId(5, 1), { name: 'Fan enable', present: appEnumerated(0) }],
  ]);

  constructor(opts: BacnetNodeOptions = {}) {
    this.mac = opts.mac ?? 5;
    this.deviceInstance = opts.deviceInstance ?? 1001;
    this.vendorId = opts.vendorId ?? 15;
    this.name = opts.name ?? 'RS485 Toolkit demo';
  }

  /** What the node transmits in answer to `frame`, or null. */
  handle(frame: Uint8Array): Uint8Array | null {
    const p = parseMstpFrame(frame);
    if (!p.ok || !p.dataCrcOk) return null;
    const toMe = p.dest === this.mac;
    const reply = (type: number, data?: number[]) =>
      buildMstpFrame({
        type,
        dest: p.src,
        src: this.mac,
        data: data ? Uint8Array.from(data) : undefined,
      });
    switch (p.type) {
      case 0: {
        if (!toMe) return null;
        const q = this.queue.shift();
        return q ?? reply(0); // nothing to say: pass the token straight back
      }
      case 1:
        return toMe ? reply(2) : null;
      case 3:
        return toMe ? buildMstpFrame({ type: 4, dest: p.src, src: this.mac, data: p.data }) : null;
      case 5:
        return toMe ? this.confirmed(p.data, p.src) : null;
      case 6:
        this.unconfirmed(p.data, p.dest === 255 || toMe);
        return null;
      default:
        return null;
    }
  }

  private unconfirmed(data: Uint8Array, forMe: boolean) {
    if (!forMe) return;
    const iAm = this.whoIsAnswer(data);
    if (iAm && this.queue.length < 8)
      this.queue.push(
        buildMstpFrame({ type: 6, dest: 255, src: this.mac, data: Uint8Array.from(iAm) }),
      );
  }

  /** NPDU + APDU of the I-Am this device sends for a Who-Is in `data` (NPDU + APDU), or null. */
  whoIsAnswer(data: Uint8Array): number[] | null {
    const npdu = parseNpdu(data);
    if (!npdu || npdu.networkMessage) return null;
    const apdu = parseApdu(data, npdu.at);
    if (!apdu || apdu.type !== 1 || apdu.service !== 8) return null; // Who-Is
    const lo = apdu.fields.lowLimit as number | undefined;
    const hi = apdu.fields.highLimit as number | undefined;
    if (
      lo !== undefined &&
      hi !== undefined &&
      (this.deviceInstance < lo || this.deviceInstance > hi)
    )
      return null;
    return [
      ...GLOBAL_NPDU,
      0x10,
      0x00,
      ...appObjectId(8, this.deviceInstance),
      ...appUnsigned(1476),
      ...appEnumerated(3),
      ...appUnsigned(this.vendorId),
    ];
  }

  private confirmed(data: Uint8Array, requester: number): Uint8Array | null {
    const a = this.confirmedAnswer(data);
    return a
      ? buildMstpFrame({ type: 6, dest: requester, src: this.mac, data: Uint8Array.from(a) })
      : null;
  }

  /** NPDU + APDU of the answer to a confirmed request in `data` (NPDU + APDU), or null. */
  confirmedAnswer(data: Uint8Array): number[] | null {
    const npdu = parseNpdu(data);
    if (!npdu || npdu.networkMessage) return null;
    const a = parseApdu(data, npdu.at);
    if (!a || a.type !== 0 || a.invokeId === null) return null;
    const reply = (apdu: number[]) => [0x01, 0x00, ...apdu];
    const invoke = a.invokeId;
    if (a.service !== 12) {
      // Reject: unrecognized service (reason 9)
      return reply([0x60, invoke, 9]);
    }
    // ReadProperty: [0] object id, [1] property, optional [2] array index
    const p = npdu.at + 4; // type/flags, max apdu, invoke id, service choice
    const o = readTag(data, p);
    const pr = o ? readTag(data, o.end) : null;
    if (!o || !pr || o.length !== 4) return reply([0x60, invoke, 0]);
    const id =
      ((data[o.at]! << 24) | (data[o.at + 1]! << 16) | (data[o.at + 2]! << 8) | data[o.at + 3]!) >>>
      0;
    let prop = 0;
    for (let i = 0; i < pr.length; i++) prop = prop * 256 + data[pr.at + i]!;
    const ix = readTag(data, pr.end);
    let index: number | undefined;
    if (ix && ix.context && ix.number === 2 && ix.kind === 'data') {
      index = 0;
      for (let i = 0; i < ix.length; i++) index = index * 256 + data[ix.at + i]!;
    }
    const error = (cls: number, code: number) => reply([0x50, invoke, 0x0c, 0x91, cls, 0x91, code]);
    const known = id === makeObjectId(8, this.deviceInstance) || this.objects.has(id);
    // Error classes: object (1) / unknown-object (31); property (2) / unknown-property (32),
    // invalid-array-index (42), property-is-not-an-array (50)
    if (!known) return error(1, 31);
    let value: number[] | null;
    if (id === makeObjectId(8, this.deviceInstance) && prop === 76) {
      const list = this.objectList();
      if (index === undefined) value = list.flatMap((x) => appObjectId(x >>> 22, x & 0x3fffff));
      else if (index === 0) value = appUnsigned(list.length);
      else if (index <= list.length)
        value = appObjectId(list[index - 1]! >>> 22, list[index - 1]! & 0x3fffff);
      else return error(2, 42);
    } else {
      value = this.property(id, prop);
      if (value && index !== undefined) return error(2, 50);
    }
    if (!value) return error(2, 32);
    return reply([
      0x30,
      invoke,
      0x0c,
      ...ctxObjectId(0, id >>> 22, id & 0x3fffff),
      ...ctxUnsigned(1, prop),
      ...(index === undefined ? [] : ctxUnsigned(2, index)),
      0x3e,
      ...value,
      0x3f,
    ]);
  }

  /** The device's object-list: the device itself, then the objects it holds. */
  private objectList(): number[] {
    return [makeObjectId(8, this.deviceInstance), ...this.objects.keys()];
  }

  private property(id: number, prop: number): number[] | null {
    const dev = makeObjectId(8, this.deviceInstance);
    const text = (s: string) => {
      const b = new TextEncoder().encode(s);
      return [0x75, b.length + 1, 0x00, ...b];
    };
    if (id === dev) {
      switch (prop) {
        case 77:
          return text(this.name);
        case 75:
          return appObjectId(8, this.deviceInstance);
        case 79:
          return appEnumerated(8);
        case 120:
          return appUnsigned(this.vendorId);
        case 121:
          return text('RS485 Toolkit');
        case 62:
          return appUnsigned(1476);
        case 98:
          return appUnsigned(1);
        default:
          return null;
      }
    }
    const obj = this.objects.get(id);
    if (obj) {
      if (prop === 85) return obj.present;
      if (prop === 77) return text(obj.name);
      if (prop === 79) return appEnumerated(id >>> 22);
      if (prop === 117 && id >>> 22 === 2) return appEnumerated(62); // degrees-celsius
    }
    return null;
  }
}
