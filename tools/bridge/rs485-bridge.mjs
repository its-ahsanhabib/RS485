#!/usr/bin/env node
/**
 * RS485 Toolkit network bridge.
 *
 * A web page cannot open a TCP socket, so this small program does it for the page: it accepts a
 * WebSocket on localhost and relays the bytes, unchanged, to ONE fixed TCP target (a Modbus TCP
 * device, or a serial-to-Ethernet gateway). No dependencies; Node 18 or newer.
 *
 *   node tools/bridge/rs485-bridge.mjs --target tcp://192.168.1.50:502
 *   node tools/bridge/rs485-bridge.mjs --serve  tcp://127.0.0.1:1502   (the page answers TCP clients)
 *
 * Safety: it listens on 127.0.0.1 only, always relays to the one target given here (the page
 * cannot choose another), checks the Host header (DNS rebinding) and the Origin header (so a random
 * website you visit cannot talk to your device through it).
 */
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import dgram from 'node:dgram';
import net from 'node:net';
import os from 'node:os';
import { pathToFileURL } from 'node:url';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
export const DEFAULT_ORIGINS = ['https://its-ahsanhabib.github.io'];
const MAX_MESSAGE = 1 << 20;

/** `tcp://host:port` → `{ host, port }`. Throws a readable error for anything else. */
export function parseTarget(text, allowPortZero = false) {
  let u;
  try {
    u = new URL(text);
  } catch {
    throw new Error(`Not a valid target: "${text}". Use tcp://host:port`);
  }
  if (u.protocol !== 'tcp:') {
    throw new Error(`Only tcp:// targets are supported for now (got ${u.protocol}//)`);
  }
  const port = Number(u.port);
  if (
    !u.hostname ||
    u.port === '' ||
    !Number.isInteger(port) ||
    port < (allowPortZero ? 0 : 1) ||
    port > 65535
  ) {
    throw new Error(`The target needs a host and a port, for example tcp://192.168.1.50:502`);
  }
  return { host: u.hostname.replace(/^\[|\]$/g, ''), port };
}

/** `udp://host:port` (an IPv4 address) → `{ host, port }`. */
export function parseUdpAddress(text) {
  let u;
  try {
    u = new URL(text);
  } catch {
    throw new Error(`Not a valid address: "${text}". Use udp://192.168.1.255:47808`);
  }
  const port = Number(u.port);
  if (
    u.protocol !== 'udp:' ||
    !/^\d{1,3}(\.\d{1,3}){3}$/.test(u.hostname) ||
    !(port >= 1 && port <= 65535)
  ) {
    throw new Error(
      `Use an IPv4 address and port, for example udp://192.168.1.255:47808 (got "${text}")`,
    );
  }
  return { host: u.hostname, port };
}

/** One WebSocket frame (server → client, never masked). */
export function encodeFrame(opcode, payload) {
  const n = payload.length;
  let head;
  if (n < 126) head = Buffer.from([0x80 | opcode, n]);
  else if (n < 65536) head = Buffer.from([0x80 | opcode, 126, n >> 8, n & 0xff]);
  else {
    head = Buffer.alloc(10);
    head[0] = 0x80 | opcode;
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(n), 2);
  }
  return Buffer.concat([head, payload]);
}

/**
 * Incremental parser for client → server frames. `push(chunk)` returns finished messages as
 * `{ opcode, data }` (fragments are joined). Throws on a protocol violation.
 */
export function createFrameParser(maxMessage = MAX_MESSAGE) {
  let buf = Buffer.alloc(0);
  let partial = [];
  let partialOp = 0;
  let partialLen = 0;
  return {
    push(chunk) {
      buf = Buffer.concat([buf, chunk]);
      const out = [];
      for (;;) {
        if (buf.length < 2) break;
        const fin = (buf[0] & 0x80) !== 0;
        const opcode = buf[0] & 0x0f;
        if ((buf[0] & 0x70) !== 0) throw new Error('Reserved bits set');
        if ((buf[1] & 0x80) === 0) throw new Error('Client frame is not masked');
        let len = buf[1] & 0x7f;
        let off = 2;
        if (len === 126) {
          if (buf.length < 4) break;
          len = buf.readUInt16BE(2);
          off = 4;
        } else if (len === 127) {
          if (buf.length < 10) break;
          const big = buf.readBigUInt64BE(2);
          if (big > BigInt(maxMessage)) throw new Error('Message too large');
          len = Number(big);
          off = 10;
        }
        if (len > maxMessage) throw new Error('Message too large');
        if (buf.length < off + 4 + len) break;
        const mask = buf.subarray(off, off + 4);
        const data = Buffer.from(buf.subarray(off + 4, off + 4 + len));
        for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
        buf = buf.subarray(off + 4 + len);
        if (opcode >= 0x8) {
          if (!fin || len > 125) throw new Error('Bad control frame');
          out.push({ opcode, data });
          continue;
        }
        if (opcode !== 0) {
          if (partial.length) throw new Error('Unexpected new message');
          partialOp = opcode;
        } else if (!partial.length) throw new Error('Unexpected continuation');
        partial.push(data);
        partialLen += len;
        if (partialLen > maxMessage) throw new Error('Message too large');
        if (fin) {
          out.push({ opcode: partialOp, data: Buffer.concat(partial) });
          partial = [];
          partialLen = 0;
        }
      }
      return out;
    },
  };
}

function originAllowed(origin, allowed) {
  if (!origin) return true; // not a browser (a script, a test): nothing to protect against
  if (allowed.includes(origin)) return true;
  try {
    const u = new URL(origin);
    return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
  } catch {
    return false;
  }
}

function hostAllowed(host) {
  if (!host) return false;
  const name = host.replace(/:\d+$/, '');
  return name === '127.0.0.1' || name === 'localhost' || name === '[::1]';
}

/**
 * Start the bridge. Give exactly one of:
 * - `target`: a TCP address to connect to (the page is the client, the device the server);
 * - `serve`: a TCP address to listen on (the page is the server, e.g. the Simulator answers a SCADA).
 * Resolves `{ port, servePort, close }` once listening (`servePort` only in serve mode).
 * @param {{ target?: string, serve?: string, port?: number, host?: string, allowOrigins?: string[],
 *           maxClients?: number, log?: (line: string) => void }} opts
 */
export async function startBridge(opts) {
  if ([opts.target, opts.serve, opts.udpSend].filter(Boolean).length !== 1) {
    throw new Error('Give exactly one of --target, --serve and --udp-send');
  }
  const target = opts.target ? parseTarget(opts.target) : null;
  const serve = opts.serve ? parseTarget(opts.serve, true) : null; // port 0 = pick a free one
  const udpSend = opts.udpSend ? parseUdpAddress(opts.udpSend) : null;
  const host = opts.host ?? '127.0.0.1';
  const allowed = [...DEFAULT_ORIGINS, ...(opts.allowOrigins ?? [])];
  const maxClients = serve || udpSend ? 1 : (opts.maxClients ?? 4);
  const log = opts.log ?? (() => {});
  const clients = new Set();
  /** Serve mode: the page that is connected right now, and the one TCP peer talking to it. */
  let activePage = null;
  let activePeer = null;

  const server = createServer((_req, res) => {
    res.writeHead(426, { 'content-type': 'text/plain' });
    res.end('RS485 Toolkit bridge: connect with a WebSocket.\n');
  });

  server.on('upgrade', (req, socket) => {
    const reject = (code, why) => {
      log(`refused: ${why}`);
      socket.end(`HTTP/1.1 ${code}\r\nConnection: close\r\n\r\n`);
    };
    const key = req.headers['sec-websocket-key'];
    if (req.headers.upgrade?.toLowerCase() !== 'websocket' || typeof key !== 'string') {
      return reject('400 Bad Request', 'not a WebSocket request');
    }
    if (host === '127.0.0.1' && !hostAllowed(req.headers.host)) {
      return reject('403 Forbidden', `Host ${req.headers.host}`);
    }
    if (!originAllowed(req.headers.origin, allowed)) {
      return reject(
        '403 Forbidden',
        `Origin ${req.headers.origin} (use --allow-origin to permit it)`,
      );
    }
    if (clients.size >= maxClients) return reject('503 Service Unavailable', 'too many clients');

    const accept = createHash('sha1')
      .update(key + GUID)
      .digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    socket.setNoDelay(true);
    clients.add(socket);

    let closed = false;
    /** The TCP side this page talks to: the device (target mode) or the current peer (serve mode). */
    let tcp = null;
    const finish = (code, reason) => {
      if (closed) return;
      closed = true;
      clients.delete(socket);
      if (!socket.destroyed) {
        const r = Buffer.from(reason ?? '');
        const p = Buffer.alloc(2 + r.length);
        p.writeUInt16BE(code, 0);
        r.copy(p, 2);
        socket.end(encodeFrame(0x8, p));
      }
      tcp?.destroy();
      if (activePage === page) {
        activePage = null;
        activePeer?.destroy();
        activePeer = null;
      }
      log(`page left${reason ? ` (${reason})` : ''}`);
    };
    const page = {
      send(buf) {
        if (!socket.destroyed) socket.write(encodeFrame(0x2, buf));
      },
    };

    const pending = []; // bytes the page sent before the TCP connection was up
    let up = false;
    if (target) {
      log(`page connected, relaying to ${target.host}:${target.port}`);
      tcp = net.connect(target.port, target.host);
      tcp.setNoDelay(true);
      tcp.on('connect', () => {
        up = true;
        for (const b of pending) tcp.write(b);
        pending.length = 0;
      });
      tcp.on('data', (d) => page.send(d));
      tcp.on('error', (e) =>
        finish(1011, `Cannot reach ${target.host}:${target.port}: ${e.message}`),
      );
      tcp.on('close', () => finish(1000, 'Target closed the connection'));
    } else if (serve) {
      log(`page connected, waiting for TCP clients on ${serve.host}:${serve.port}`);
      activePage = page;
    } else {
      log(
        `page connected, UDP via port ${udpPort}, default destination ${udpSend.host}:${udpSend.port}`,
      );
      activePage = page;
    }

    const parser = createFrameParser();
    socket.on('data', (chunk) => {
      let msgs;
      try {
        msgs = parser.push(chunk);
      } catch (e) {
        return finish(1002, e.message);
      }
      for (const m of msgs) {
        if (m.opcode === 0x2) {
          if (udpSend) sendDatagram(m.data);
          else if (serve) activePeer?.write(m.data);
          else if (up) tcp.write(m.data);
          else pending.push(m.data);
        } else if (m.opcode === 0x8) finish(1000);
        else if (m.opcode === 0x9) socket.write(encodeFrame(0xa, m.data));
        // text frames and pongs are ignored
      }
    });
    socket.on('close', () => finish(1001));
    socket.on('error', () => finish(1006));
  });

  /** Serve mode: the TCP listener. One peer at a time; it is relayed to the connected page. */
  let tcpServer = null;
  if (serve) {
    tcpServer = net.createServer((peer) => {
      if (!activePage) {
        log(`TCP client refused: no page is connected yet`);
        return peer.destroy();
      }
      if (activePeer) {
        log('TCP client refused: another one is connected');
        return peer.destroy();
      }
      peer.setNoDelay(true);
      activePeer = peer;
      log(`TCP client connected from ${peer.remoteAddress}`);
      const page = activePage;
      peer.on('data', (d) => page.send(d));
      peer.on('error', () => {});
      peer.on('close', () => {
        if (activePeer === peer) activePeer = null;
        log('TCP client left');
      });
    });
  }

  /**
   * UDP mode (BACnet/IP). Every WebSocket message is one datagram, and carries a 6-byte peer address
   * (IPv4 + port, big endian) in front: where to send it (all zeros = the default destination), or
   * where it came from. The page can only send to the default destination, to hosts named with
   * --allow, and to peers that have already sent us something.
   */
  let udp = null;
  let udpPort = 0;
  const peers = new Set();
  const allowedHosts = new Set([...(opts.allowHosts ?? []), ...(udpSend ? [udpSend.host] : [])]);
  const localAddrs = new Set(
    Object.values(os.networkInterfaces())
      .flat()
      .filter(Boolean)
      .map((i) => i.address),
  );
  function sendDatagram(msg) {
    if (!udp || msg.length < 7 || msg.length > 1500) return log('dropped a datagram (bad size)');
    const anywhere = msg.subarray(0, 6).every((b) => b === 0);
    const host = anywhere ? udpSend.host : `${msg[0]}.${msg[1]}.${msg[2]}.${msg[3]}`;
    const port = anywhere ? udpSend.port : (msg[4] << 8) | msg[5];
    if (!anywhere && !allowedHosts.has(host) && !peers.has(`${host}:${port}`)) {
      return log(`refused: ${host}:${port} is not allowed (not heard from; use --allow ${host})`);
    }
    udp.send(msg.subarray(6), port, host, (e) => e && log(`UDP send failed: ${e.message}`));
  }
  if (udpSend) {
    udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    udp.on('message', (data, rinfo) => {
      // our own broadcast comes back to us: not interesting
      if (localAddrs.has(rinfo.address) && rinfo.port === udpPort) return;
      if (!activePage) return;
      peers.add(`${rinfo.address}:${rinfo.port}`);
      // a BBMD we are allowed to talk to forwards other devices' broadcasts (BVLC Forwarded-NPDU, 0x04,
      // with the original sender's address in front of the NPDU): those devices may be answered directly
      if (
        allowedHosts.has(rinfo.address) &&
        data.length >= 10 &&
        data[0] === 0x81 &&
        data[1] === 0x04
      ) {
        peers.add(`${data[4]}.${data[5]}.${data[6]}.${data[7]}:${(data[8] << 8) | data[9]}`);
      }
      if (peers.size > 1024) peers.delete(peers.values().next().value);
      const head = Buffer.alloc(6);
      const o = rinfo.address.split('.').map(Number);
      head.set(o, 0);
      head.writeUInt16BE(rinfo.port, 4);
      activePage.send(Buffer.concat([head, data]));
    });
    udp.on('error', (e) => log(`UDP error: ${e.message}`));
  }

  const listen = (srv, port, h) =>
    new Promise((resolve, reject) => {
      srv.once('error', reject);
      srv.listen(port, h, () => resolve(srv.address().port));
    });
  const port = await listen(server, opts.port ?? 8765, host);
  let servePort;
  try {
    if (tcpServer) servePort = await listen(tcpServer, serve.port, serve.host);
  } catch (e) {
    server.close();
    throw e;
  }
  if (udp) {
    try {
      await new Promise((resolve, reject) => {
        udp.once('error', reject);
        udp.bind(opts.udpBind ?? 47808, opts.udpHost ?? '0.0.0.0', () => {
          udp.removeListener('error', reject);
          resolve();
        });
      });
      udp.setBroadcast(true);
      udpPort = udp.address().port;
    } catch (e) {
      server.close();
      udp.close();
      throw new Error(`Cannot listen on UDP port ${opts.udpBind ?? 47808}: ${e.message}`);
    }
  }
  return {
    port,
    servePort,
    udpPort: udp ? udpPort : undefined,
    close: () =>
      new Promise((done) => {
        udp?.close();
        for (const s of clients) s.destroy();
        activePeer?.destroy();
        tcpServer?.close();
        server.close(() => done());
      }),
  };
}

function usage() {
  return `RS485 Toolkit network bridge

Usage: node tools/bridge/rs485-bridge.mjs --target tcp://HOST:PORT [options]
       node tools/bridge/rs485-bridge.mjs --udp-send udp://BROADCAST:47808 [options]
       node tools/bridge/rs485-bridge.mjs --serve  tcp://HOST:PORT [options]

  --target URL        connect to a device, for example tcp://192.168.1.50:502
  --serve URL         instead, LISTEN for TCP clients (a SCADA, a Modbus master) and pass them
                      to the page, e.g. tcp://127.0.0.1:1502 (use 0.0.0.0 to allow other PCs)
                      One of --target / --serve / --udp-send is required
  --udp-send URL      UDP mode (BACnet/IP): the default destination, usually the subnet
                      broadcast, e.g. udp://192.168.1.255:47808
  --udp-bind N        local UDP port (default 47808; 0 = any, enough for unicast to devices)
  --allow HOST        UDP mode: also let the page send to this IPv4 address (repeatable);
                      devices that have answered (or that a BBMD forwarded) are allowed automatically
  --port N            WebSocket port on this PC (default 8765)
  --allow-origin URL  also accept pages from this origin (repeatable). Always allowed:
                      ${DEFAULT_ORIGINS.join(', ')}, and localhost
  --help              this text
`;
}

async function main(argv) {
  const opts = { allowOrigins: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === '--target') opts.target = val();
    else if (a === '--serve') opts.serve = val();
    else if (a === '--udp-send') opts.udpSend = val();
    else if (a === '--udp-bind') opts.udpBind = Number(val());
    else if (a === '--allow') (opts.allowHosts ??= []).push(val());
    else if (a === '--port') opts.port = Number(val());
    else if (a === '--allow-origin') opts.allowOrigins.push(val());
    else if (a === '--help' || a === '-h') return console.log(usage());
    else throw new Error(`Unknown option ${a}`);
  }
  if ([opts.target, opts.serve, opts.udpSend].filter(Boolean).length !== 1) {
    throw new Error('Give exactly one of --target, --serve and --udp-send');
  }
  if (opts.port !== undefined && !(opts.port >= 0 && opts.port <= 65535)) {
    throw new Error('--port must be 0 to 65535');
  }
  const b = await startBridge({ ...opts, log: (l) => console.log(new Date().toISOString(), l) });
  console.log(`Bridge ready. In the app choose Network and enter  ws://127.0.0.1:${b.port}`);
  console.log(
    opts.target
      ? `Relaying to ${opts.target}. Press Ctrl+C to stop.`
      : opts.serve
        ? `Listening for TCP clients on ${opts.serve}. Press Ctrl+C to stop.`
        : `BACnet/IP: UDP port ${b.udpPort}, default destination ${opts.udpSend}. Press Ctrl+C to stop.`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(`Error: ${e.message}\n`);
    console.error(usage());
    process.exit(1);
  });
}
