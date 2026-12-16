import dgram from 'node:dgram';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addressBytes,
  bacnetIp,
  build,
  checkIntegrity,
  expectedResponseLength,
  formatAddress,
  parse,
  wrapBvlc,
} from '../src/protocols/bacnet/ip';
import { BacnetIpNode } from '../src/transport/bacnetIpNode';
import { MockTransport } from '../src/transport/mock';
import { discoverDevices } from '../src/modes/builder/bacnetDiscovery';
import { bacnetIpSniffer, probeBvlc } from '../src/modes/sniffer/bacnetIpSniffer';
import { performExchange } from '../src/protocols/exchange';
import { getProtocol } from '../src/protocols/registry';
import { FieldError } from '../src/protocols/types';
import { WebSocketTransport, type WebSocketCtor } from '../src/transport/webSocket';
import { DEFAULT_BUS } from '../src/transport/types';
import { formatHex, parseHex } from '../src/util/hex';
import { startBridge } from '../tools/bridge/rs485-bridge.mjs';

const hex = (s: string) => parseHex(s).bytes;
const fmt = formatHex;
const ZERO = '00 00 00 00 00 00';

describe('BACnet/IP frames', () => {
  it('Who-Is is the standard broadcast', () => {
    expect(fmt(build({ message: 4 }))).toBe(`${ZERO} 81 0B 00 0C 01 20 FF FF 00 FF 10 08`);
  });
  it('Who-Is with a device range', () => {
    const f = build({ message: 5, lowLimit: 1000, highLimit: 2000 });
    expect(fmt(f)).toBe(`${ZERO} 81 0B 00 12 01 20 FF FF 00 FF 10 08 0A 03 E8 1A 07 D0`);
    expect(parse(f).summary).toMatch(/Who-Is devices 1000\.\.2000/);
  });
  it('ReadProperty to a device is a unicast, with its address in front', () => {
    const f = build({
      message: 7,
      address: '192.168.1.50',
      objectType: 8,
      objectInstance: 1001,
      property: 77,
      invokeId: 0,
    });
    expect(fmt(f)).toBe('C0 A8 01 32 BA C0 81 0A 00 11 01 04 00 05 00 0C 0C 02 00 03 E9 19 4D');
  });
  it('a port can be given; a typed address turns Who-Is into a unicast', () => {
    expect(addressBytes('10.0.0.7:47809')).toEqual([10, 0, 0, 7, 0xba, 0xc1]);
    expect(build({ message: 4, address: '10.0.0.7' })[7]).toBe(0x0a);
    expect(build({ message: 4 })[7]).toBe(0x0b);
  });
  it('I-Am, WriteProperty and custom data build and decode', () => {
    expect(parse(build({ message: 6, deviceInstance: 1234, vendorId: 15 })).summary).toMatch(
      /I-Am.*1234/,
    );
    const w = parse(
      build({
        message: 8,
        address: '10.0.0.7',
        objectType: 2,
        objectInstance: 1,
        property: 85,
        value: 20.5,
        priority: 8,
      }),
    );
    expect(w.summary).toMatch(/WriteProperty/);
    const c = build({ message: 10, address: '', data: '01 00 10 08', broadcast: true });
    expect(fmt(c)).toBe(`${ZERO} 81 0B 00 08 01 00 10 08`);
    expect(build({ message: 10, data: '01 00 10 08' })[7]).toBe(0x0a);
  });
  it.each([
    ['not an address', { address: 'hello' }],
    ['octet over 255', { address: '1.2.3.400' }],
    ['port 0', { address: '1.2.3.4:0' }],
    ['message 3', { message: 3 }],
    ['bad hex', { message: 10, data: 'zz' }],
  ])('rejects: %s', (_n, f) => {
    expect(() => build({ message: 4, ...f })).toThrow(FieldError);
  });
});

describe('parse', () => {
  it('decodes a request and its spans', () => {
    const f = build({
      message: 7,
      address: '192.168.1.50',
      objectType: 8,
      objectInstance: 1001,
      property: 77,
      invokeId: 9,
    });
    const p = parse(f);
    expect(p.valid).toBe(true);
    expect(p.kind).toBe('request');
    expect(p.fields).toMatchObject({
      address: '192.168.1.50:47808',
      function: 0x0a,
      service: 'ReadProperty',
      invokeId: 9,
    });
    expect(p.spans.map((s) => s.name)).toEqual(
      expect.arrayContaining([
        'Peer address',
        'BVLC type',
        'BVLC function',
        'BVLC length',
        'NPDU',
        'APDU',
      ]),
    );
    expect(p.summary).toMatch(
      /Original-Unicast-NPDU 192\.168\.1\.50:47808: ReadProperty \(invoke 9\)/,
    );
  });
  it('decodes BVLC-Result and Forwarded-NPDU', () => {
    const r = parse(wrapBvlc([1, 2, 3, 4, 0xba, 0xc0], 0x00, [0x00, 0x30]));
    expect(r.summary).toMatch(/NAK \(0x0030\)/);
    expect(r.kind).toBe('response');
    const fwd = wrapBvlc(
      [1, 2, 3, 4, 0xba, 0xc0],
      0x04,
      [10, 0, 0, 9, 0xba, 0xc0, 0x01, 0x20, 0xff, 0xff, 0x00, 0xff, 0x10, 0x08],
    );
    const p = parse(fwd);
    expect(p.fields.origin).toBe('10.0.0.9:47808');
    expect(p.summary).toMatch(/Forwarded-NPDU.*from 10\.0\.0\.9:47808: Who-Is/);
  });
  it.each([
    ['too short', '00 00 00 00 00 00 81 0A'],
    ['not 0x81', '00 00 00 00 00 00 82 0A 00 06 01 00'],
    ['length mismatch', '00 00 00 00 00 00 81 0A 00 09 01 00'],
  ])('rejects: %s', (_n, h) => {
    expect(parse(hex(h)).valid).toBe(false);
    expect(checkIntegrity(hex(h))).toBe(false);
  });
  it('never throws on random bytes', () => {
    let s = 99;
    const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) >> 8) & 255;
    for (let i = 0; i < 800; i++) {
      const b = Uint8Array.from({ length: rnd() % 60 }, rnd);
      if (b.length > 9 && i % 2) {
        b[6] = 0x81;
        b[8] = 0;
        b[9] = b.length - 6;
      }
      expect(() => parse(b)).not.toThrow();
    }
  });
  it('formats addresses', () => {
    expect(formatAddress(hex(ZERO))).toBe('default');
    expect(formatAddress(hex('0A 00 00 07 BA C0'))).toBe('10.0.0.7:47808');
  });
});

describe('plugin behaviour', () => {
  it('is registered', () => expect(getProtocol('bacnet-ip')).toBe(bacnetIp));
  it('only a unicast confirmed request expects an answer', () => {
    const rp = parse(build({ message: 7, address: '10.0.0.7' }));
    expect(bacnetIp.expectsResponse!(rp)).toBe(true);
    expect(bacnetIp.expectsResponse!(parse(build({ message: 4 })))).toBe(false);
  });
  it('cuts datagrams by the BVLC length', () => {
    expect(expectedResponseLength(hex('00 00 00 00 00 00 81'))).toBeNull();
    expect(expectedResponseLength(hex('00 00 00 00 00 00 81 0A 00 11'))).toBe(23);
    expect(expectedResponseLength(hex('00 00 00 00 00 00 80 0A 00 11'))).toBe('unknown');
  });
});

describe('demo devices', () => {
  const node = new BacnetIpNode();
  const reqs = (f: Uint8Array) => node.handle(f).map((r) => parse(r));

  it('both answer a Who-Is with an I-Am, as broadcasts, from their own address', () => {
    const r = reqs(build({ message: 4 }));
    expect(r.map((p) => p.fields.address)).toEqual(['192.168.1.50:47808', '192.168.1.51:47808']);
    expect(r.map((p) => p.fields.device)).toEqual(['device,1001', 'device,1002']);
    expect(r.every((p) => p.fields.function === 0x0b)).toBe(true);
  });
  it('a range limits who answers', () => {
    const r = reqs(build({ message: 5, lowLimit: 1002, highLimit: 1002 }));
    expect(r).toHaveLength(1);
    expect(r[0]!.fields.device).toBe('device,1002');
  });
  it('ReadProperty goes to the addressed device (or the first, if no address)', () => {
    const q = (address: string) =>
      reqs(
        build({
          message: 7,
          address,
          objectType: 8,
          objectInstance: 1002,
          property: 77,
          invokeId: 3,
        }),
      );
    const second = q('192.168.1.51');
    expect(second).toHaveLength(1);
    expect(second[0]!.summary).toMatch(/RS485 Toolkit demo 2/);
    expect(second[0]!.fields.invokeId).toBe(3);
    expect(q('')).toHaveLength(1); // device 1 answers (with an error: it has no object 1002)
    expect(q('192.168.1.99')).toHaveLength(0);
  });
  it('ignores junk', () => {
    expect(node.handle(hex('01 02'))).toEqual([]);
    expect(node.handle(hex(`${ZERO} 81 0A 00 20 01 00`))).toEqual([]);
  });
});

describe('exchange and discovery over the demo link', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  async function rig() {
    const t = new MockTransport({ mode: 'bacnet-ip' });
    await t.open({ ...DEFAULT_BUS });
    return {
      t,
      io: {
        send: (b: Uint8Array) => t.write(b),
        onRx: (cb: Parameters<MockTransport['onData']>[0]) => t.onData(cb),
      },
    };
  }

  it('discovers both devices', async () => {
    const { io } = await rig();
    const found: number[] = [];
    const p = discoverDevices(io, { waitMs: 1000, onDevice: (d) => found.push(d.instance) });
    await vi.advanceTimersByTimeAsync(1100);
    const devices = await p;
    expect(devices.map((d) => [d.address, d.instance, d.vendorId, d.maxApdu])).toEqual([
      ['192.168.1.50:47808', 1001, 15, 1476],
      ['192.168.1.51:47808', 1002, 15, 1476],
    ]);
    expect(found).toEqual([1001, 1002]);
  });

  it('a range-limited discovery finds one', async () => {
    const { io } = await rig();
    const p = discoverDevices(io, { waitMs: 500, lowLimit: 1002, highLimit: 1009 });
    await vi.advanceTimersByTimeAsync(600);
    expect((await p).map((d) => d.instance)).toEqual([1002]);
  });

  it('reads a device name with performExchange, pairing by invoke id and address', async () => {
    const { io } = await rig();
    const p = performExchange(
      io,
      bacnetIp,
      build({
        message: 7,
        address: '192.168.1.51',
        objectType: 8,
        objectInstance: 1002,
        property: 77,
        invokeId: 7,
      }),
      { timeoutMs: 500, retries: 0 },
    );
    await vi.advanceTimersByTimeAsync(100);
    const res = await p;
    expect(res.status).toBe('ok');
    expect(res.parsed?.summary).toMatch(/RS485 Toolkit demo 2/);
  });

  it('a silent address times out', async () => {
    const { io } = await rig();
    const p = performExchange(
      io,
      bacnetIp,
      build({
        message: 7,
        address: '192.168.1.99',
        objectType: 8,
        objectInstance: 1002,
        property: 77,
      }),
      { timeoutMs: 100, retries: 0 },
    );
    await vi.advanceTimersByTimeAsync(300);
    expect((await p).status).toBe('timeout');
  });
});

describe('sniffer', () => {
  it('finds datagrams, junk and half datagrams', () => {
    expect(probeBvlc(hex('00 00 00 00 00 00 81 0A')).kind).toBe('need-more');
    expect(probeBvlc(hex('00 00 00 00 00 00 80 0A 00 08'))).toEqual({ kind: 'garbage' });
    expect(probeBvlc(build({ message: 4 }))).toMatchObject({ kind: 'frame', length: 18 });
  });
  it('pairs an answer with its request by invoke id and shows an error as an exception', () => {
    const a = bacnetIpSniffer.createAnalyzer();
    const node = new BacnetIpNode();
    const req = build({
      message: 7,
      address: '192.168.1.50',
      objectType: 8,
      objectInstance: 1001,
      property: 77,
      invokeId: 4,
    });
    expect(a.analyze(1, req, true)).toMatchObject({ kind: 'request', slave: 50, fc: 0x0a });
    const ok = node.handle(req)[0]!;
    expect(a.analyze(2, ok, true)).toMatchObject({ kind: 'response', pairN: 1, orphan: false });
    const bad = build({
      message: 7,
      address: '192.168.1.50',
      objectType: 8,
      objectInstance: 9999,
      property: 77,
      invokeId: 5,
    });
    a.analyze(3, bad, true);
    expect(a.analyze(4, node.handle(bad)[0]!, true)).toMatchObject({ kind: 'exception', pairN: 3 });
    expect(a.analyze(5, hex('FF FF'), false).kind).toBe('unknown');
  });
});

// ---- the bridge in UDP mode, with real UDP sockets ------------------------------------------------------------

describe('bridge --udp-send', () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()!();
  });
  vi.setConfig({ testTimeout: 10_000 });

  const waitFor = async (cond: () => boolean) => {
    const end = Date.now() + 3000;
    while (!cond()) {
      if (Date.now() > end) throw new Error('timeout');
      await new Promise((r) => setTimeout(r, 10));
    }
  };

  /** A fake device: a UDP socket that runs the demo node and answers whoever wrote to it. */
  async function startDevice() {
    const sock = dgram.createSocket('udp4');
    const seen: Buffer[] = [];
    const node = new BacnetIpNode([
      {
        ip: [127, 0, 0, 1],
        node: new (await import('../src/transport/bacnetNode')).BacnetNode({
          deviceInstance: 4321,
        }),
      },
    ]);
    sock.on('message', (msg, rinfo) => {
      seen.push(msg);
      // the page's datagram has a 6-byte address in front: the device only sees the BVLC part
      const wrapped = Uint8Array.from([0, 0, 0, 0, 0, 0, ...msg]);
      for (const answer of node.handle(wrapped))
        sock.send(answer.subarray(6), rinfo.port, rinfo.address);
    });
    await new Promise<void>((r) => sock.bind(0, '127.0.0.1', r));
    cleanups.push(() => void sock.close());
    return { port: (sock.address() as AddressInfo).port, seen };
  }

  async function connect(extra: Record<string, unknown> = {}) {
    const dev = await startDevice();
    const b = (await startBridge({
      udpSend: `udp://127.0.0.1:${dev.port}`,
      udpBind: 0,
      port: 0,
      ...extra,
    })) as { port: number; udpPort: number; close(): Promise<void> };
    cleanups.push(() => b.close());
    const t = new WebSocketTransport(
      `ws://127.0.0.1:${b.port}`,
      WebSocket as unknown as WebSocketCtor,
    );
    await t.open();
    cleanups.push(() => t.close());
    const got: Uint8Array[] = [];
    t.onData((c) => got.push(c.bytes));
    return { dev, b, t, got };
  }

  it('discovers a device and reads its name through real UDP', async () => {
    const { dev, t, got } = await connect();
    await t.write(build({ message: 4 }));
    await waitFor(() => got.length >= 1);
    const iAm = parse(got[0]!);
    expect(iAm.fields).toMatchObject({
      address: '127.0.0.1:' + dev.port,
      service: 'I-Am',
      device: 'device,4321',
    });
    // what the device saw is the plain BVLC message, without our address envelope
    expect(fmt(Uint8Array.from(dev.seen[0]!))).toBe('81 0B 00 0C 01 20 FF FF 00 FF 10 08');

    // the device has spoken, so the page may now address it directly
    await t.write(
      build({
        message: 7,
        address: `127.0.0.1:${dev.port}`,
        objectType: 8,
        objectInstance: 4321,
        property: 77,
        invokeId: 2,
      }),
    );
    await waitFor(() => got.length >= 2);
    expect(parse(got[1]!).summary).toMatch(/RS485 Toolkit demo/);
  });

  it('refuses a destination nobody approved, allows one named with --allow', async () => {
    const { t } = await connect();
    const other = dgram.createSocket('udp4');
    const received: Buffer[] = [];
    other.on('message', (m) => received.push(m));
    await new Promise<void>((r) => other.bind(0, '127.0.0.2', r));
    cleanups.push(() => void other.close());
    const otherPort = (other.address() as AddressInfo).port;
    await t.write(build({ message: 4, address: `127.0.0.2:${otherPort}` }));
    await new Promise((r) => setTimeout(r, 200));
    expect(received).toHaveLength(0); // dropped by the bridge
  });

  it('--allow lets the page write to a named host', async () => {
    const other = dgram.createSocket('udp4');
    const received: Buffer[] = [];
    other.on('message', (m) => received.push(m));
    await new Promise<void>((r) => other.bind(0, '127.0.0.2', r));
    cleanups.push(() => void other.close());
    const otherPort = (other.address() as AddressInfo).port;
    const { t } = await connect({ allowHosts: ['127.0.0.2'] });
    await t.write(build({ message: 4, address: `127.0.0.2:${otherPort}` }));
    await waitFor(() => received.length === 1);
    expect(fmt(Uint8Array.from(received[0]!))).toBe('81 0A 00 0C 01 20 FF FF 00 FF 10 08');
  });

  it('a device named by the BBMD (Forwarded-NPDU) may be written to; any other host may not', async () => {
    // the "BBMD": answers any datagram with a Forwarded-NPDU that says "this came from 127.0.0.2:<port>"
    const target = dgram.createSocket('udp4');
    const device = dgram.createSocket('udp4');
    const stranger = dgram.createSocket('udp4');
    const gotDevice: Buffer[] = [];
    const gotStranger: Buffer[] = [];
    device.on('message', (m) => gotDevice.push(m));
    stranger.on('message', (m) => gotStranger.push(m));
    await Promise.all(
      [device, stranger].map((x) => new Promise<void>((r) => x.bind(0, '127.0.0.2', r))),
    );
    await new Promise<void>((r) => target.bind(0, '127.0.0.1', r));
    cleanups.push(() => void [target, device, stranger].forEach((x) => x.close()));
    const devicePort = (device.address() as AddressInfo).port;
    const strangerPort = (stranger.address() as AddressInfo).port;
    target.on('message', (_m, rinfo) => {
      const fwd = Buffer.from([
        0x81,
        0x04,
        0x00,
        0x0e,
        127,
        0,
        0,
        2,
        devicePort >> 8,
        devicePort & 0xff,
        0x01,
        0x20,
        0xff,
        0xff,
        0x00,
        0xff,
        0x10,
        0x00,
      ]);
      fwd.writeUInt16BE(fwd.length, 2);
      target.send(fwd, rinfo.port, rinfo.address);
    });
    const b = (await startBridge({
      udpSend: `udp://127.0.0.1:${(target.address() as AddressInfo).port}`,
      udpBind: 0,
      port: 0,
    })) as { port: number; close(): Promise<void> };
    cleanups.push(() => b.close());
    const t = new WebSocketTransport(
      `ws://127.0.0.1:${b.port}`,
      WebSocket as unknown as WebSocketCtor,
    );
    await t.open();
    cleanups.push(() => t.close());
    const got: Uint8Array[] = [];
    t.onData((c) => got.push(c.bytes));
    await t.write(build({ message: 11, ttl: 60 })); // to the BBMD (the default address)
    await waitFor(() => got.length === 1);
    expect(parse(got[0]!).fields.origin).toBe(`127.0.0.2:${devicePort}`);
    await t.write(build({ message: 4, address: `127.0.0.2:${devicePort}` }));
    await t.write(build({ message: 4, address: `127.0.0.2:${strangerPort}` }));
    await waitFor(() => gotDevice.length === 1);
    await new Promise((r) => setTimeout(r, 200));
    expect(gotStranger).toHaveLength(0);
  });

  it('needs exactly one mode and a valid address', async () => {
    await expect(
      startBridge({ target: 'tcp://a:1', udpSend: 'udp://1.2.3.4:47808', port: 0 }),
    ).rejects.toThrow(/exactly one/);
    await expect(startBridge({ udpSend: 'udp://hostname:47808', port: 0 })).rejects.toThrow(/IPv4/);
    await expect(startBridge({ udpSend: 'tcp://1.2.3.4:47808', port: 0 })).rejects.toThrow();
  });
});
