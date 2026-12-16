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
import net from 'node:net';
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
  if (!!opts.target === !!opts.serve) throw new Error('Give exactly one of --target and --serve');
  const target = opts.target ? parseTarget(opts.target) : null;
  const serve = opts.serve ? parseTarget(opts.serve, true) : null; // port 0 = pick a free one
  const host = opts.host ?? '127.0.0.1';
  const allowed = [...DEFAULT_ORIGINS, ...(opts.allowOrigins ?? [])];
  const maxClients = serve ? 1 : (opts.maxClients ?? 4);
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
    } else {
      log(`page connected, waiting for TCP clients on ${serve.host}:${serve.port}`);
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
          if (serve) activePeer?.write(m.data);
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
  return {
    port,
    servePort,
    close: () =>
      new Promise((done) => {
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
       node tools/bridge/rs485-bridge.mjs --serve  tcp://HOST:PORT [options]

  --target URL        connect to a device, for example tcp://192.168.1.50:502
  --serve URL         instead, LISTEN for TCP clients (a SCADA, a Modbus master) and pass them
                      to the page, e.g. tcp://127.0.0.1:1502 (use 0.0.0.0 to allow other PCs)
                      One of --target / --serve is required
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
    else if (a === '--port') opts.port = Number(val());
    else if (a === '--allow-origin') opts.allowOrigins.push(val());
    else if (a === '--help' || a === '-h') return console.log(usage());
    else throw new Error(`Unknown option ${a}`);
  }
  if (!opts.target === !opts.serve) throw new Error('Give exactly one of --target and --serve');
  if (opts.port !== undefined && !(opts.port >= 0 && opts.port <= 65535)) {
    throw new Error('--port must be 0 to 65535');
  }
  const b = await startBridge({ ...opts, log: (l) => console.log(new Date().toISOString(), l) });
  console.log(`Bridge ready. In the app choose Network and enter  ws://127.0.0.1:${b.port}`);
  console.log(
    opts.target
      ? `Relaying to ${opts.target}. Press Ctrl+C to stop.`
      : `Listening for TCP clients on ${opts.serve}. Press Ctrl+C to stop.`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(`Error: ${e.message}\n`);
    console.error(usage());
    process.exit(1);
  });
}
