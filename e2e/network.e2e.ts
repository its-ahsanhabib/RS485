import dgram from 'node:dgram';
import fs from 'node:fs';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'puppeteer-core';
import { startBridge } from '../tools/bridge/rs485-bridge.mjs';
import { MbapFramer } from '../src/framing/mbapFramer';
import { appendChecksum } from '../src/crc';
import { build, wrapMbap } from '../src/protocols/modbusTcp';
import { BacnetIpNode } from '../src/transport/bacnetIpNode';
import { BacnetNode } from '../src/transport/bacnetNode';
import { ModbusSlaveSim } from '../src/transport/modbusSlaveSim';
import { formatHex } from '../src/util/hex';
import {
  bodyText,
  click,
  clickTab,
  expectNoErrors,
  fill,
  launch,
  nav,
  openApp,
  openDemo,
  waitText,
} from './helpers';

let browser: Browser;
let device: net.Server;
let devicePort = 0;
let bridge: { port: number; close(): Promise<void> };

beforeAll(async () => {
  browser = await launch();
  // a TCP "device": answers every message with the bytes inverted
  device = net.createServer((s) => {
    s.on('data', (d) => s.write(Buffer.from(d.map((b) => b ^ 0xff))));
    s.on('error', () => {});
  });
  await new Promise<void>((r) => device.listen(0, '127.0.0.1', r));
  devicePort = (device.address() as AddressInfo).port;
  bridge = await startBridge({ target: `tcp://127.0.0.1:${devicePort}`, port: 0 });
});
afterAll(async () => {
  await browser?.close();
  await bridge?.close();
  device?.close();
});

describe('Network connection through the bridge', () => {
  it('connects, exchanges bytes with the TCP device, hides serial settings, disconnects', async () => {
    const app = await openApp(browser);
    await click(app.page, 'Network');
    await fill(app.page, 'Bridge address', `ws://127.0.0.1:${bridge.port}`);
    await app.page.click('form button[type=submit]');
    await waitText(app.page, `Connected · 127.0.0.1:${bridge.port}`);
    // baud / parity do not apply to a network link
    expect(await app.page.$('fieldset.port-settings')).toBeNull();

    await nav(app.page, 'Terminal');
    await app.page.type('input[aria-label="Data to send"]', '01 03 00 00 00 02');
    await app.page.keyboard.press('Enter');
    await waitText(app.page, 'FE FC FF FF FF FD');

    await click(app.page, 'Disconnect');
    await waitText(app.page, 'Disconnected');
    expect(await app.page.$('fieldset.port-settings')).not.toBeNull();
    expectNoErrors(app);
    await app.close();
  });

  it('says so when the bridge is not running, and rejects a bad address', async () => {
    const app = await openApp(browser);
    await click(app.page, 'Network');
    await fill(app.page, 'Bridge address', 'http://nonsense');
    await waitText(app.page, 'must start with ws://');
    await fill(app.page, 'Bridge address', 'ws://127.0.0.1:9');
    await app.page.click('form button[type=submit]');
    await waitText(app.page, 'Is the bridge running?');
    expect(await bodyText(app.page)).toContain('Error');
    await app.close();
  });

  it('reports a device that hangs up as a lost connection', async () => {
    const app = await openApp(browser);
    const dead = net.createServer((s) => s.destroy());
    await new Promise<void>((r) => dead.listen(0, '127.0.0.1', r));
    const b = await startBridge({
      target: `tcp://127.0.0.1:${(dead.address() as AddressInfo).port}`,
      port: 0,
    });
    await click(app.page, 'Network');
    await fill(app.page, 'Bridge address', `ws://127.0.0.1:${b.port}`);
    await app.page.click('form button[type=submit]');
    await waitText(app.page, /Connection lost|closed the connection/);
    await b.close();
    dead.close();
    await app.close();
  });
});

/** A real Modbus TCP server (the register memory of the app's own slave model behind an MBAP framer). */
function startModbusTcpServer(): Promise<{ port: number; close(): void; requests: number[] }> {
  const requests: number[] = [];
  const slave = new ModbusSlaveSim({ demoData: true });
  const server = net.createServer((sock) => {
    const framer = new MbapFramer({
      onFrame: (f) => {
        requests.push((f[0]! << 8) | f[1]!);
        const res = slave.handle(appendChecksum(f.subarray(6), 'crc16-modbus'));
        if (res) sock.write(wrapMbap((f[0]! << 8) | f[1]!, res.subarray(0, res.length - 2)));
      },
    });
    sock.on('data', (d) => framer.push(new Uint8Array(d)));
    sock.on('error', () => {});
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({
        port: (server.address() as AddressInfo).port,
        close: () => server.close(),
        requests,
      }),
    ),
  );
}

describe('Modbus TCP', () => {
  it('polls the demo Modbus TCP slave (Poller shows the framing)', async () => {
    const app = await openApp(browser);
    await openDemo(app.page, 'modbus-tcp');
    await nav(app.page, 'Poller');
    await waitText(app.page, 'Framing: Modbus TCP');
    await fill(app.page, 'Count', '20');
    await fill(app.page, 'Interval (ms)', '100');
    await click(app.page, 'Start polling');
    await app.page.waitForFunction(() => {
      const m = /Requests\s*\n?\s*(\d+)/.exec(document.body.innerText);
      return m && Number(m[1]) >= 5;
    });
    expect(await bodyText(app.page)).toMatch(/Timeouts\s*\n?\s*0/);
    await click(app.page, 'Stop');
    expectNoErrors(app);
    await app.close();
  });

  it('Builder: Modbus TCP shows the MBAP header, sends, and decodes the answer', async () => {
    const app = await openApp(browser);
    await openDemo(app.page, 'modbus-tcp');
    await nav(app.page, 'Builder');
    await clickTab(app.page, 'Modbus TCP');
    await waitText(app.page, 'Transaction id');
    await click(app.page, 'Send');
    await waitText(app.page, /1 attempt/);
    const t = await bodyText(app.page);
    expect(t).toMatch(/Response\s*OK/);
    expect(t).toMatch(/transaction\s+1\s+protocol\s+0\s+length\s+6\s+unit\s+1/);
    expectNoErrors(app);
    await app.close();
  });

  it('Poller over the network reaches a real Modbus TCP server through the bridge', async () => {
    const srv = await startModbusTcpServer();
    const b = await startBridge({ target: `tcp://127.0.0.1:${srv.port}`, port: 0 });
    const app = await openApp(browser);
    await click(app.page, 'Network');
    await fill(app.page, 'Bridge address', `ws://127.0.0.1:${b.port}`);
    expect(
      await app.page.$eval(
        'select[aria-label="The device speaks"]',
        (e) => (e as HTMLSelectElement).selectedOptions[0]!.textContent,
      ),
    ).toContain('Modbus TCP');
    await app.page.click('form button[type=submit]');
    await waitText(app.page, `Connected · 127.0.0.1:${b.port}`);
    await nav(app.page, 'Poller');
    await waitText(app.page, 'Framing: Modbus TCP');
    await fill(app.page, 'Count', '10');
    await fill(app.page, 'Interval (ms)', '100');
    await click(app.page, 'Start polling');
    await app.page.waitForFunction(() => {
      const m = /Requests\s*\n?\s*(\d+)/.exec(document.body.innerText);
      return m && Number(m[1]) >= 4;
    });
    expect(await bodyText(app.page)).toMatch(/Timeouts\s*\n?\s*0/);
    await click(app.page, 'Stop');
    expect(srv.requests.length).toBeGreaterThanOrEqual(4);
    expect(srv.requests.slice(0, 3)).toEqual([1, 2, 3]); // the transaction id counts up
    expectNoErrors(app);
    await app.close();
    await b.close();
    srv.close();
  });

  it('Simulator answers a TCP client (a SCADA) through the bridge in serve mode', async () => {
    const b = (await startBridge({ serve: 'tcp://127.0.0.1:0', port: 0 })) as {
      port: number;
      servePort: number;
      close(): Promise<void>;
    };
    const app = await openApp(browser);
    await click(app.page, 'Network');
    await fill(app.page, 'Bridge address', `ws://127.0.0.1:${b.port}`);
    await app.page.click('form button[type=submit]');
    await waitText(app.page, `Connected · 127.0.0.1:${b.port}`);
    await nav(app.page, 'Simulator');
    await click(app.page, 'Load demo data');
    await click(app.page, 'Start simulator');
    await waitText(app.page, 'Stop');

    const client = net.connect(b.servePort, '127.0.0.1');
    const got: number[] = [];
    client.on('data', (d) => got.push(...d));
    await new Promise<void>((r) => client.once('connect', () => r()));
    client.write(build({ transaction: 0x2a, slave: 1, fc: 3, start: 3, count: 2 }));
    await app.page.waitForFunction(() => /Answered\s*\n?\s*1/.test(document.body.innerText));
    await new Promise((r) => setTimeout(r, 200));
    // holding[i] = i in the demo data
    expect(formatHex(Uint8Array.from(got))).toBe('00 2A 00 00 00 07 01 03 04 00 03 00 04');
    client.destroy();
    await click(app.page, 'Stop');
    expectNoErrors(app);
    await app.close();
    await b.close();
  });
});

describe('BACnet/IP', () => {
  it('demo devices: Find devices lists both, Read name fills the form and the answer decodes', async () => {
    const app = await openApp(browser);
    await openDemo(app.page, 'bacnet-ip');
    await nav(app.page, 'Builder');
    await clickTab(app.page, 'BACnet/IP');
    await click(app.page, 'Find devices (Who-Is)');
    await waitText(app.page, '192.168.1.51:47808');
    const t = await bodyText(app.page);
    expect(t).toContain('192.168.1.50:47808');
    expect(t).toMatch(/1001/);
    expect(t).toMatch(/1002/);
    // the second row's "Read name"
    await app.page.click('table[aria-label="Devices found"] tbody tr:nth-child(2) button');
    await click(app.page, 'Send');
    await waitText(app.page, 'RS485 Toolkit demo 2');
    expectNoErrors(app);
    await app.close();
  });

  it('demo devices: List objects reads the object-list with names, Read value fills the form', async () => {
    const app = await openApp(browser);
    await openDemo(app.page, 'bacnet-ip');
    await nav(app.page, 'Builder');
    await clickTab(app.page, 'BACnet/IP');
    await click(app.page, 'Find devices (Who-Is)');
    await waitText(app.page, '192.168.1.51:47808');
    await click(app.page, 'List objects'); // the first device
    await waitText(app.page, 'Fan enable', 20_000);
    const t = await bodyText(app.page);
    expect(t).toContain('Objects of device 1001');
    expect(t).toContain('Room temperature');
    expect(t).toContain('binary-value');
    expect(t).toContain('3 objects');
    // Read value on the analog-value row asks for its present value
    await app.page.click('table[aria-label="Objects found"] tbody tr:nth-child(2) button');
    await click(app.page, 'Send');
    await waitText(app.page, '21.5');
    expectNoErrors(app);
    await app.close();
  });

  it('demo BBMD: Through a BBMD registers, then lists the devices it forwards', async () => {
    const app = await openApp(browser);
    await openDemo(app.page, 'bacnet-ip');
    await nav(app.page, 'Builder');
    await clickTab(app.page, 'BACnet/IP');
    await app.page.click('.disc input[type=checkbox]');
    await click(app.page, 'Find devices (Who-Is)');
    await waitText(app.page, 'Registered for 300 s');
    await waitText(app.page, '192.168.1.51:47808');
    const t = await bodyText(app.page);
    expect(t).toContain('192.168.1.50:47808');
    expect(t).toMatch(/1001/);
    expect(t).toMatch(/1002/);
    expectNoErrors(app);
    await app.close();
  });

  it('through the bridge in UDP mode: real datagrams to a fake device', async () => {
    const sock = dgram.createSocket('udp4');
    const node = new BacnetIpNode([
      {
        ip: [127, 0, 0, 1],
        node: new BacnetNode({ deviceInstance: 7777, name: 'Boiler controller' }),
      },
    ]);
    sock.on('message', (msg, rinfo) => {
      for (const a of node.handle(Uint8Array.from([0, 0, 0, 0, 0, 0, ...msg]))) {
        sock.send(a.subarray(6), rinfo.port, rinfo.address);
      }
    });
    await new Promise<void>((r) => sock.bind(0, '127.0.0.1', r));
    const devicePort = (sock.address() as AddressInfo).port;
    const b = await startBridge({ udpSend: `udp://127.0.0.1:${devicePort}`, udpBind: 0, port: 0 });
    const app = await openApp(browser);
    await click(app.page, 'Network');
    await fill(app.page, 'Bridge address', `ws://127.0.0.1:${b.port}`);
    await app.page.select('select[aria-label="The device speaks"]', 'bacnet-ip');
    await app.page.click('form button[type=submit]');
    await waitText(app.page, `Connected · 127.0.0.1:${b.port}`);
    await nav(app.page, 'Builder');
    await clickTab(app.page, 'BACnet/IP');
    await click(app.page, 'Find devices (Who-Is)');
    await waitText(app.page, `127.0.0.1:${devicePort}`);
    expect(await bodyText(app.page)).toContain('7777');
    await app.page.click('table[aria-label="Devices found"] button');
    await click(app.page, 'Send');
    await waitText(app.page, 'Boiler controller');
    expectNoErrors(app);
    await app.close();
    await b.close();
    sock.close();
  });
});

describe('Help for starting the bridge', () => {
  const cmd = (page: import('puppeteer-core').Page) =>
    page.$eval('pre[aria-label="Command to run"]', (e) => e.textContent ?? '');

  it('a failed connection opens it, with a command for this OS that follows the typed address', async () => {
    const app = await openApp(browser);
    await click(app.page, 'Network');
    await fill(app.page, 'Bridge address', 'ws://127.0.0.1:9');
    await app.page.click('form button[type=submit]');
    await waitText(app.page, 'Is the bridge running?');
    // the help opened by itself
    expect(await app.page.$eval('details.help', (d) => (d as HTMLDetailsElement).open)).toBe(true);
    // the browser here is Chrome on Linux
    expect(await app.page.$eval('.oses [aria-pressed=true]', (b) => b.textContent)).toBe('Linux');
    let c = await cmd(app.page);
    expect(c).toMatch(
      /^curl -O https?:\/\/[^ ]+\/rs485-bridge\.mjs && node rs485-bridge\.mjs --target tcp:\/\/192\.168\.1\.50:502 --port 9$/,
    );

    await click(app.page, 'Windows');
    c = await cmd(app.page);
    expect(c).toMatch(/^curl\.exe -O .*rs485-bridge\.mjs; node rs485-bridge\.mjs --target/);
    expect(await bodyText(app.page)).toContain('PowerShell');

    await fill(app.page, 'Device address', '10.1.2.3:1502');
    expect(await cmd(app.page)).toContain('--target tcp://10.1.2.3:1502');
    await fill(app.page, 'Device address', 'x; rm -rf ~');
    expect(await bodyText(app.page)).toContain('Enter an address such as');
    expect(await app.page.$('pre[aria-label="Command to run"]')).toBeNull(); // no command for a bad address
    // (no expectNoErrors: Chrome itself logs the refused WebSocket connection as a console error)
    await app.close();
  });

  it('follows what the device speaks: BACnet/IP, raw, and the Simulator option', async () => {
    const app = await openApp(browser);
    await click(app.page, 'Network');
    await app.page.click('details.help summary');
    await app.page.select('select[aria-label="The device speaks"]', 'bacnet-ip');
    expect(await cmd(app.page)).toContain('--udp-send udp://192.168.1.255:47808');
    await app.page.select('select[aria-label="The device speaks"]', 'raw');
    expect(await cmd(app.page)).toContain('--target tcp://192.168.1.60:4001');
    await app.page.select('select[aria-label="The device speaks"]', 'modbus-tcp');
    await app.page.click('details.help input[type=checkbox]');
    expect(await cmd(app.page)).toContain('--serve tcp://127.0.0.1:1502');
    expect(await app.page.$('input[aria-label="Device address"]')).toBeNull();
    expectNoErrors(app);
    await app.close();
  });

  it('the site serves the bridge itself, identical to tools/bridge, and the command points at it', async () => {
    const app = await openApp(browser);
    const served = await app.page.evaluate(async () => {
      const r = await fetch('./rs485-bridge.mjs');
      return { ok: r.ok, type: r.headers.get('content-type'), text: await r.text() };
    });
    expect(served.ok).toBe(true);
    expect(served.type).toMatch(/javascript/);
    expect(served.text).toBe(fs.readFileSync('tools/bridge/rs485-bridge.mjs', 'utf8'));
    await click(app.page, 'Network');
    await app.page.click('details.help summary');
    const href = await app.page.$eval('a.dl', (a) => (a as HTMLAnchorElement).href);
    expect(href).toBe(new URL('./rs485-bridge.mjs', app.page.url()).href);
    expect(await cmd(app.page)).toContain(href);
    await app.close();
  });
});
