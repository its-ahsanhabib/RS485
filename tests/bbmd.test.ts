import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bacnetIp, build, parse } from '../src/protocols/bacnet/ip';
import { BacnetIpNode } from '../src/transport/bacnetIpNode';
import { MockTransport } from '../src/transport/mock';
import { discoverDevices } from '../src/modes/builder/bacnetDiscovery';
import { performExchange } from '../src/protocols/exchange';
import { FieldError } from '../src/protocols/types';
import { DEFAULT_BUS } from '../src/transport/types';
import { formatHex } from '../src/util/hex';

const fmt = formatHex;
const wire = (b: Uint8Array) => fmt(b.subarray(6));

describe('foreign device registration and Distribute-Broadcast-To-Network', () => {
  it('builds Register-Foreign-Device with the time to live', () => {
    expect(wire(build({ message: 11, ttl: 300 }))).toBe('81 05 00 06 01 2C');
    expect(wire(build({ message: 11 }))).toBe('81 05 00 06 01 2C'); // default 300 s
    expect(fmt(build({ message: 11, ttl: 60, address: '10.0.0.1' }).subarray(0, 6))).toBe(
      '0A 00 00 01 BA C0',
    );
  });
  it('rejects a time to live outside 1–65535', () => {
    for (const ttl of [0, 65536, 1.5, 'x']) {
      expect(() => build({ message: 11, ttl })).toThrow(FieldError);
    }
  });
  it('builds a Who-Is for the BBMD to distribute', () => {
    expect(wire(build({ message: 12 }))).toBe('81 09 00 0C 01 20 FF FF 00 FF 10 08');
    expect(wire(build({ message: 12, lowLimit: 1000, highLimit: 2000 }))).toBe(
      '81 09 00 12 01 20 FF FF 00 FF 10 08 0A 03 E8 1A 07 D0',
    );
  });
  it('decodes them', () => {
    const reg = parse(build({ message: 11, ttl: 120, address: '10.0.0.1' }));
    expect(reg.valid).toBe(true);
    expect(reg.fields).toMatchObject({ functionName: 'Register-Foreign-Device', ttl: 120 });
    expect(reg.summary).toContain('time to live 120 s');
    const d = parse(build({ message: 12 }));
    expect(d.fields).toMatchObject({
      functionName: 'Distribute-Broadcast-To-Network',
      service: 'Who-Is',
    });
  });
  it('names the BVLC-Result codes', () => {
    const r = (code: number) =>
      parse(Uint8Array.from([0, 0, 0, 0, 0, 0, 0x81, 0x00, 0, 6, code >> 8, code & 255]));
    expect(r(0).summary).toContain('success');
    expect(r(0x0030).summary).toContain('Register-Foreign-Device NAK');
    expect(r(0x0060).summary).toContain('Distribute-Broadcast-To-Network NAK (0x0060)');
    expect(r(0x1234).summary).toContain('NAK (0x1234)');
  });
  it('a registration expects, and pairs with, a BVLC-Result', () => {
    const req = parse(build({ message: 11, address: '10.0.0.1' }));
    expect(bacnetIp.expectsResponse!(req)).toBe(true);
    const ok = parse(Uint8Array.from([10, 0, 0, 1, 0xba, 0xc0, 0x81, 0, 0, 6, 0, 0]));
    const elsewhere = parse(Uint8Array.from([10, 0, 0, 2, 0xba, 0xc0, 0x81, 0, 0, 6, 0, 0]));
    expect(bacnetIp.pair!(req, ok)).toBe(true);
    expect(bacnetIp.pair!(req, elsewhere)).toBe(false);
    expect(bacnetIp.expectsResponse!(parse(build({ message: 12 })))).toBe(false);
  });
});

describe('the demo BBMD', () => {
  const send = (node: BacnetIpNode, b: Uint8Array) => node.handle(b).map(parse);

  it('refuses to distribute before a registration', () => {
    const [r, ...more] = send(new BacnetIpNode(), build({ message: 12 }));
    expect(more).toHaveLength(0);
    expect(r!.fields.result).toBe(0x0060);
  });
  it('accepts a registration, then forwards the I-Am of every device with its origin', () => {
    const node = new BacnetIpNode();
    const [ok] = send(node, build({ message: 11, ttl: 60 }));
    expect(ok!.fields).toMatchObject({ function: 0, result: 0, address: '192.168.1.1:47808' });
    const fwd = send(node, build({ message: 12 }));
    expect(fwd.map((f) => [f.fields.functionName, f.fields.origin, f.fields.device])).toEqual([
      ['Forwarded-NPDU', '192.168.1.50:47808', 'device,1001'],
      ['Forwarded-NPDU', '192.168.1.51:47808', 'device,1002'],
    ]);
    expect(fwd.every((f) => f.valid && f.fields.service === 'I-Am')).toBe(true);
  });
  it('honours the device range', () => {
    const node = new BacnetIpNode();
    send(node, build({ message: 11 }));
    const fwd = send(node, build({ message: 12, lowLimit: 1002, highLimit: 1002 }));
    expect(fwd.map((f) => f.fields.device)).toEqual(['device,1002']);
  });
  it('answers only when addressed to it (or to the default)', () => {
    const node = new BacnetIpNode();
    expect(node.handle(build({ message: 11, address: '192.168.1.99' }))).toHaveLength(0);
    expect(node.handle(build({ message: 11, address: '192.168.1.1' }))).toHaveLength(1);
    expect(node.registered).toBe(true);
  });
  it('NAKs a registration with no time to live', () => {
    const node = new BacnetIpNode();
    const zero = Uint8Array.from([0, 0, 0, 0, 0, 0, 0x81, 0x05, 0, 6, 0, 0]);
    expect(send(node, zero)[0]!.fields.result).toBe(0x0030);
    expect(node.registered).toBe(false);
  });
  it('the devices ignore the BBMD functions themselves', () => {
    const node = new BacnetIpNode();
    // sent to a device address: no answer from anybody
    expect(node.handle(build({ message: 12, address: '192.168.1.50' }))).toHaveLength(0);
  });
});

describe('discovery through a BBMD', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  async function rig() {
    const t = new MockTransport({ mode: 'bacnet-ip' });
    await t.open({ ...DEFAULT_BUS });
    return {
      send: (b: Uint8Array) => t.write(b),
      onRx: (cb: Parameters<MockTransport['onData']>[0]) => t.onData(cb),
    };
  }

  it('registers, asks, and lists the devices where they really are', async () => {
    const io = await rig();
    let ttl = 0;
    const p = discoverDevices(io, {
      bbmd: { ttl: 90 },
      waitMs: 500,
      onRegistered: (t) => (ttl = t),
    });
    await vi.advanceTimersByTimeAsync(1000);
    const devices = await p;
    expect(ttl).toBe(90);
    expect(devices.map((d) => [d.address, d.instance])).toEqual([
      ['192.168.1.50:47808', 1001],
      ['192.168.1.51:47808', 1002],
    ]);
  });

  it('a registration with the BBMD can be seen with performExchange too', async () => {
    const io = await rig();
    const p = performExchange(io, bacnetIp, build({ message: 11 }), {
      timeoutMs: 1000,
      retries: 0,
    });
    await vi.advanceTimersByTimeAsync(500);
    const r = await p;
    expect(r.status).toBe('ok');
    expect(r.parsed?.fields.result).toBe(0);
  });

  it('says so when the BBMD does not answer', async () => {
    const quiet = { send: async () => undefined, onRx: () => () => undefined };
    const p = discoverDevices(quiet, { bbmd: { registerWaitMs: 300 } });
    const caught = expect(p).rejects.toThrow(/did not answer the registration/);
    await vi.advanceTimersByTimeAsync(400);
    await caught;
  });

  it('says so when the BBMD refuses', async () => {
    let listener: ((c: { bytes: Uint8Array }) => void) | null = null;
    const io = {
      send: async () => {
        listener?.({
          bytes: Uint8Array.from([10, 0, 0, 1, 0xba, 0xc0, 0x81, 0, 0, 6, 0x00, 0x30]),
        });
      },
      onRx: (cb: (c: { bytes: Uint8Array }) => void) => {
        listener = cb;
        return () => (listener = null);
      },
    };
    await expect(discoverDevices(io, { bbmd: {} })).rejects.toThrow(
      /refused the registration \(Register-Foreign-Device NAK\)/,
    );
  });

  it('stops listening after a failure', async () => {
    let listening = 0;
    const io = {
      send: async () => undefined,
      onRx: () => {
        listening++;
        return () => listening--;
      },
    };
    const p = discoverDevices(io, { bbmd: { registerWaitMs: 100 } });
    const caught = expect(p).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(200);
    await caught;
    expect(listening).toBe(0);
  });
});
