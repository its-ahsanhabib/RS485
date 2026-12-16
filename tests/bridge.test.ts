import net from 'node:net';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createFrameParser,
  encodeFrame,
  parseTarget,
  startBridge,
} from '../tools/bridge/rs485-bridge.mjs';
import {
  WebSocketTransport,
  bridgeUrlProblem,
  type WebSocketCtor,
} from '../src/transport/webSocket';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

/** A TCP "device": echoes every byte back inverted, so we can tell it was really the device. */
async function startDevice() {
  const seen: Buffer[] = [];
  const sockets = new Set<net.Socket>();
  const server = net.createServer((s) => {
    sockets.add(s);
    s.on('data', (d) => {
      seen.push(d);
      s.write(Buffer.from(d.map((b: number) => b ^ 0xff)));
    });
    s.on('error', () => {});
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  cleanups.push(() => {
    for (const s of sockets) s.destroy();
    server.close();
  });
  return { port: (server.address() as AddressInfo).port, seen, sockets };
}

async function startBridgeFor(port: number, extra: Record<string, unknown> = {}) {
  const b = await startBridge({ target: `tcp://127.0.0.1:${port}`, port: 0, ...extra });
  cleanups.push(() => b.close());
  return b as { port: number; close: () => Promise<void> };
}

describe('parseTarget', () => {
  it('accepts tcp host:port', () => {
    expect(parseTarget('tcp://192.168.1.50:502')).toEqual({ host: '192.168.1.50', port: 502 });
    expect(parseTarget('tcp://[::1]:502')).toEqual({ host: '::1', port: 502 });
  });
  it.each([
    'http://x:1',
    'tcp://nohost',
    'tcp://h:0',
    'tcp://h:70000',
    'nonsense',
    'udp://h:47808',
  ])('rejects %s', (t) => expect(() => parseTarget(t)).toThrow());
});

describe('frame parser', () => {
  const masked = (opcode: number, payload: Buffer, fin = true) => {
    const mask = Buffer.from([1, 2, 3, 4]);
    const m = (i: number) => mask[i & 3] ?? 0;
    const body = Buffer.from(payload.map((b, i) => b ^ m(i)));
    const n = payload.length;
    const head =
      n < 126
        ? Buffer.from([(fin ? 0x80 : 0) | opcode, 0x80 | n])
        : Buffer.from([(fin ? 0x80 : 0) | opcode, 0x80 | 126, n >> 8, n & 255]);
    return Buffer.concat([head, mask, body]);
  };
  it('decodes masked frames split across chunks', () => {
    const p = createFrameParser();
    const f = masked(2, Buffer.from([1, 2, 3, 4, 5]));
    expect(p.push(f.subarray(0, 3))).toEqual([]);
    const out = p.push(f.subarray(3));
    expect(out).toHaveLength(1);
    expect([...out[0]!.data]).toEqual([1, 2, 3, 4, 5]);
  });
  it('joins fragments and handles 16-bit lengths', () => {
    const p = createFrameParser();
    const big = Buffer.alloc(300, 7);
    const out = [
      ...p.push(masked(2, big.subarray(0, 100), false)),
      ...p.push(masked(0, big.subarray(100))),
    ];
    expect(out).toHaveLength(1);
    expect(out[0]!.data.length).toBe(300);
  });
  it('rejects unmasked frames, oversize messages and stray continuations', () => {
    expect(() => createFrameParser().push(Buffer.from([0x82, 0x01, 0x00]))).toThrow(/masked/);
    expect(() => createFrameParser(10).push(masked(2, Buffer.alloc(20)))).toThrow(/large/);
    expect(() => createFrameParser().push(masked(0, Buffer.from([1])))).toThrow();
  });
  it('encodes server frames', () => {
    expect([...encodeFrame(2, Buffer.from([9]))]).toEqual([0x82, 1, 9]);
    expect(encodeFrame(2, Buffer.alloc(200)).subarray(0, 4)).toEqual(
      Buffer.from([0x82, 126, 0, 200]),
    );
  });
});

describe('bridge end to end', () => {
  it('relays bytes both ways through WebSocketTransport', async () => {
    const dev = await startDevice();
    const b = await startBridgeFor(dev.port);
    const t = new WebSocketTransport(
      `ws://127.0.0.1:${b.port}`,
      WebSocket as unknown as WebSocketCtor,
    );
    const got: number[] = [];
    t.onData((c) => got.push(...c.bytes));
    await t.open();
    expect(t.isOpen).toBe(true);
    await t.write(new Uint8Array([0x01, 0x03, 0x00, 0x00, 0x00, 0x02]));
    await vi_waitFor(() => got.length >= 6);
    expect(got).toEqual([0xfe, 0xfc, 0xff, 0xff, 0xff, 0xfd]);
    expect(Buffer.concat(dev.seen).length).toBe(6);
    const closed = new Promise<string>((r) => t.onClose((i) => r(i.reason)));
    await t.close();
    expect(await closed).toBe('closed');
    expect(t.isOpen).toBe(false);
  });

  it('reports a device that is not reachable', async () => {
    // find a free port, then close it
    const s = net.createServer();
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    const dead = (s.address() as AddressInfo).port;
    await new Promise<void>((r) => s.close(() => r()));
    const b = await startBridgeFor(dead);
    const t = new WebSocketTransport(
      `ws://127.0.0.1:${b.port}`,
      WebSocket as unknown as WebSocketCtor,
    );
    // the socket opens, then the bridge closes it with the reason
    const lost = new Promise<string>((r) => t.onClose((i) => r(i.error?.message ?? i.reason)));
    await t.open();
    expect(await lost).toMatch(/Cannot reach/);
  });

  it('tells the app when the device hangs up', async () => {
    const dev = await startDevice();
    const b = await startBridgeFor(dev.port);
    const t = new WebSocketTransport(
      `ws://127.0.0.1:${b.port}`,
      WebSocket as unknown as WebSocketCtor,
    );
    await t.open();
    const info = new Promise<{ reason: string }>((r) => t.onClose(r));
    await vi_waitFor(() => dev.sockets.size === 1);
    for (const s of dev.sockets) s.destroy();
    expect((await info).reason).toBe('lost');
    expect(t.isOpen).toBe(false);
    await expect(t.write(new Uint8Array([1]))).rejects.toThrow(/Not connected/);
  });

  it('refuses a foreign Origin and a wrong Host, accepts localhost and listed origins', async () => {
    const dev = await startDevice();
    const b = await startBridgeFor(dev.port, { allowOrigins: ['https://example.test'] });
    const tryOrigin = (origin: string | undefined, host?: string) =>
      new Promise<'open' | 'refused'>((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${b.port}`, {
          headers: { ...(origin ? { Origin: origin } : {}), ...(host ? { Host: host } : {}) },
        });
        ws.on('open', () => {
          ws.close();
          resolve('open');
        });
        ws.on('error', () => resolve('refused'));
      });
    expect(await tryOrigin('https://evil.example')).toBe('refused');
    expect(await tryOrigin('https://example.test')).toBe('open');
    expect(await tryOrigin('https://its-ahsanhabib.github.io')).toBe('open');
    expect(await tryOrigin('http://localhost:5173')).toBe('open');
    expect(await tryOrigin(undefined)).toBe('open');
    expect(await tryOrigin(undefined, 'attacker.example')).toBe('refused');
  });
});

describe('WebSocketTransport', () => {
  it('fails fast when nothing listens', async () => {
    const s = net.createServer();
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    const port = (s.address() as AddressInfo).port;
    await new Promise<void>((r) => s.close(() => r()));
    const t = new WebSocketTransport(
      `ws://127.0.0.1:${port}`,
      WebSocket as unknown as WebSocketCtor,
    );
    await expect(t.open()).rejects.toThrow(/Is the bridge running/);
    expect(t.isOpen).toBe(false);
  });
  it('has no BREAK', async () => {
    const t = new WebSocketTransport('ws://x', WebSocket as unknown as WebSocketCtor);
    await expect(t.setBreak()).rejects.toThrow(/no BREAK/);
  });
  it('validates the address', () => {
    expect(bridgeUrlProblem('ws://127.0.0.1:8765')).toBeNull();
    expect(bridgeUrlProblem('wss://bridge.lan/x')).toBeNull();
    expect(bridgeUrlProblem('http://127.0.0.1')).toMatch(/ws:\/\//);
    expect(bridgeUrlProblem('nonsense')).toMatch(/Enter an address/);
  });
});

async function vi_waitFor(cond: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 10));
  }
}
