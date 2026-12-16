import { BacnetNode } from './bacnetNode';
import { BACNET_PORT, ENVELOPE, wrapBvlc } from '../protocols/bacnet/ip';

export interface DemoIpDevice {
  /** IPv4 octets. */
  ip: [number, number, number, number];
  node: BacnetNode;
}

/**
 * Two pretend BACnet/IP devices for the Demo port (and for tests): device 1001 at 192.168.1.50 and
 * device 1002 at 192.168.1.51. They answer Who-Is with an I-Am (as a broadcast, like real ones) and
 * ReadProperty with the same objects as the MS/TP demo node.
 *
 * A pretend BBMD (192.168.1.1) is there too. A page that registers with it (Register-Foreign-Device) gets
 * the I-Am answers of both devices, as Forwarded-NPDU, for a Who-Is sent with Distribute-Broadcast-To-Network;
 * without a registration it refuses (NAK 0x0060), as a real BBMD does.
 *
 * Input and output are what the bridge exchanges with the page: a 6-byte peer address (IPv4 + port),
 * then a BVLC message. An all-zero address means "the bridge default" (a broadcast, or the only device).
 */
export class BacnetIpNode {
  readonly devices: DemoIpDevice[];
  /** The pretend BBMD's address, and whether the page has registered with it. */
  readonly bbmdIp: [number, number, number, number] = [192, 168, 1, 1];
  registered = false;

  constructor(devices?: DemoIpDevice[]) {
    this.devices = devices ?? [
      { ip: [192, 168, 1, 50], node: new BacnetNode({ deviceInstance: 1001 }) },
      {
        ip: [192, 168, 1, 51],
        node: new BacnetNode({ deviceInstance: 1002, name: 'RS485 Toolkit demo 2', vendorId: 15 }),
      },
    ];
  }

  /** What the devices send back for one datagram from the page. */
  handle(datagram: Uint8Array): Uint8Array[] {
    if (datagram.length < ENVELOPE + 5 || datagram[6] !== 0x81) return [];
    const len = (datagram[8]! << 8) | datagram[9]!;
    if (len !== datagram.length - ENVELOPE) return [];
    const fn = datagram[7]!;
    const to = datagram.subarray(0, 4);
    const anywhere = datagram.subarray(0, 6).every((b) => b === 0);
    const port = (datagram[4]! << 8) | datagram[5]!;
    if (fn === 0x05 || fn === 0x09) {
      const forMe = anywhere || (this.bbmdIp.every((b, k) => b === to[k]) && port === BACNET_PORT);
      return forMe ? this.bbmd(fn, datagram.subarray(10)) : [];
    }
    if (fn !== 0x0a && fn !== 0x0b) return [];
    const npdu = datagram.subarray(10);
    const out: Uint8Array[] = [];
    this.devices.forEach((d, i) => {
      const addressed = anywhere
        ? fn === 0x0b || i === 0
        : d.ip.every((b, k) => b === to[k]) && port === BACNET_PORT;
      if (!addressed) return;
      const from = [...d.ip, BACNET_PORT >> 8, BACNET_PORT & 0xff];
      const iAm = d.node.whoIsAnswer(npdu);
      if (iAm) out.push(wrapBvlc(from, 0x0b, iAm));
      const answer = d.node.confirmedAnswer(npdu);
      if (answer && fn === 0x0a) out.push(wrapBvlc(from, 0x0a, answer));
    });
    return out;
  }

  /** The BBMD's answer to a registration (body = time to live) or a Distribute-Broadcast-To-Network (body = NPDU). */
  private bbmd(fn: number, body: Uint8Array): Uint8Array[] {
    const from = [...this.bbmdIp, BACNET_PORT >> 8, BACNET_PORT & 0xff];
    const result = (code: number) => wrapBvlc(from, 0x00, [code >> 8, code & 0xff]);
    if (fn === 0x05) {
      if (body.length !== 2 || ((body[0]! << 8) | body[1]!) === 0) return [result(0x0030)];
      this.registered = true;
      return [result(0)];
    }
    if (!this.registered) return [result(0x0060)];
    const out: Uint8Array[] = [];
    for (const d of this.devices) {
      const iAm = d.node.whoIsAnswer(body);
      if (iAm)
        out.push(wrapBvlc(from, 0x04, [...d.ip, BACNET_PORT >> 8, BACNET_PORT & 0xff, ...iAm]));
    }
    return out;
  }
}
