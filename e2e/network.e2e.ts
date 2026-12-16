import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'puppeteer-core';
import { startBridge } from '../tools/bridge/rs485-bridge.mjs';
import { bodyText, click, expectNoErrors, fill, launch, nav, openApp, waitText } from './helpers';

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
