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
 * Input and output are what the bridge exchanges with the page: a 6-byte peer address (IPv4 + port),
 * then a BVLC message. An all-zero address means "the bridge default" (a broadcast, or the only device).
 */
export class BacnetIpNode {
  readonly devices: DemoIpDevice[];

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
    if (fn !== 0x0a && fn !== 0x0b) return [];
    const npdu = datagram.subarray(10);
    const to = datagram.subarray(0, 4);
    const anywhere = datagram.subarray(0, 6).every((b) => b === 0);
    const port = (datagram[4]! << 8) | datagram[5]!;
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
}
