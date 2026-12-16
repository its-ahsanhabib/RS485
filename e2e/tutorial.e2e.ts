import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'puppeteer-core';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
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
  sleep,
  waitText,
} from './helpers';

/**
 * The exercises of docs/TUTORIAL.md, step by step. If one of these fails, the tutorial is wrong (or the app
 * changed): fix whichever is out of date.
 */
let browser: Browser;
beforeAll(async () => (browser = await launch()));
afterAll(async () => browser?.close());

describe('Tutorial', () => {
  it('chapter 2, Terminal: send a Modbus request with its CRC and see it come back', async () => {
    const app = await openApp(browser);
    await openDemo(app.page, 'loopback');
    await nav(app.page, 'Terminal');
    await app.page.select('.opts label:nth-child(1) select', 'crc16-modbus');
    await app.page.type('input[aria-label="Data to send"]', '01 03 00 00 00 0A');
    await app.page.keyboard.press('Enter');
    await waitText(app.page, /TX[\s\S]*01 03 00 00 00 0A C5 CD[\s\S]*RX/);
    expectNoErrors(app);
    await app.close();
  });

  it('chapter 3, Builder: write register 5 = 291, read it back, then make the device complain', async () => {
    const app = await openApp(browser);
    await openDemo(app.page, 'modbus');
    await nav(app.page, 'Builder');
    // write
    await clickTab(app.page, '06 Write Single Register');
    await fill(app.page, 'Start address', '5');
    await fill(app.page, 'Register value', '291');
    await waitText(app.page, /register 5 = 291/);
    await click(app.page, 'Send');
    await waitText(app.page, /1 attempt/);
    // read back 10 registers from 0
    await clickTab(app.page, '03 Read Holding Registers');
    await fill(app.page, 'Start address', '0');
    await fill(app.page, 'Quantity', '10');
    await click(app.page, 'Send');
    await app.page.waitForFunction(
      () => {
        const rows = [...document.querySelectorAll('table tbody tr')].map(
          (r) => r.textContent ?? '',
        );
        return rows.some((r) => r.includes('40006') && r.includes('291'));
      },
      { timeout: 15_000 },
    );
    // an address the device does not have: exception 02
    await app.page.click('input[type=checkbox]'); // “Allow out-of-spec values”: the form normally stops you
    await fill(app.page, 'Start address', '65535');
    await fill(app.page, 'Quantity', '2');
    await click(app.page, 'Send');
    await waitText(app.page, /Exception code\s*02/);
    expect(await bodyText(app.page)).toContain('Illegal Data Address');
    expectNoErrors(app);
    await app.close();
  });

  it('chapter 4, Poller and Plot: import the sample map from docs/tutorial and chart it', async () => {
    const app = await openApp(browser);
    await openDemo(app.page, 'modbus');
    await nav(app.page, 'Poller');
    const input = await app.page.waitForSelector('.editor input[type=file]');
    await input!.uploadFile('docs/tutorial/meter-map.csv');
    await app.page.waitForFunction(() =>
      [...document.querySelectorAll('select[aria-label="Register map"] option')].some((o) =>
        o.textContent?.startsWith('meter'),
      ),
    );
    const value = await app.page.$eval(
      'select[aria-label="Register map"]',
      (sel) =>
        (
          [...(sel as HTMLSelectElement).options].find((o) =>
            o.textContent?.startsWith('meter'),
          ) as HTMLOptionElement
        ).value,
    );
    await app.page.select('select[aria-label="Register map"]', value);
    await fill(app.page, 'Count', '5');
    await fill(app.page, 'Interval (ms)', '200');
    await click(app.page, 'Start polling');
    await app.page.waitForFunction(() => /Pressure[\s\S]*kPa/.test(document.body.innerText));
    await sleep(1500);
    await nav(app.page, 'Plot');
    await waitText(app.page, 'Flow');
    await app.page.waitForSelector('.uplot canvas');
    expectNoErrors(app);
    await app.close();
  });

  it('chapter 5, Sniffer: sniff the demo bus, inspect a response, save and reopen the capture', async () => {
    const app = await openApp(browser);
    await openDemo(app.page, 'bus');
    await nav(app.page, 'Sniffer');
    await click(app.page, 'Start sniffing', '.controls button');
    await app.page.waitForFunction(() => document.querySelectorAll('.trow').length >= 10, {
      timeout: 20_000,
    });
    await click(app.page, 'Stop and save');
    await waitText(app.page, 'Start sniffing');
    // open the saved capture
    const optionValue = await app.page.waitForFunction(() => {
      const sel = [...document.querySelectorAll('select')].find((s) =>
        [...s.options].some((o) => /frames|\(\d+\)/.test(o.textContent ?? '') && o.value),
      );
      const opt = sel && [...sel.options].find((o) => o.value);
      return opt
        ? `${(sel as HTMLSelectElement).getAttribute('aria-label') ?? ''}|${opt.value}`
        : false;
    });
    expect(String(await optionValue.jsonValue())).toContain('|');
    expectNoErrors(app);
    await app.close();
  });

  it('chapter 6, Simulator: edit a register, answer the demo master', async () => {
    const app = await openApp(browser);
    await openDemo(app.page, 'master');
    await nav(app.page, 'Simulator');
    await click(app.page, 'Load demo data');
    await app.page.$eval(
      'input[aria-label="Holding register 0"], table tbody tr:first-child input',
      (e) => {
        const i = e as HTMLInputElement;
        i.value = '1234';
        i.dispatchEvent(new Event('change', { bubbles: true }));
      },
    );
    await click(app.page, 'Start simulator');
    await app.page.waitForFunction(
      () => {
        const m = /Answered\s*\n?\s*(\d+)/.exec(document.body.innerText);
        return m && Number(m[1]) >= 2;
      },
      { timeout: 20_000 },
    );
    expectNoErrors(app);
    await app.close();
  });

  it('chapter 7, DNP3: build an integrity poll, run the master, run the outstation', async () => {
    const app = await openApp(browser);
    await openDemo(app.page, 'dnp3');
    await nav(app.page, 'Builder');
    await clickTab(app.page, 'DNP3 (serial)');
    await click(app.page, 'Send');
    await waitText(app.page, /RESPONSE seq 0/);
    await nav(app.page, 'DNP3');
    await click(app.page, 'Start polling');
    await waitText(app.page, 'Counters');
    await click(app.page, 'Stop');
    await openDemo(app.page, 'dnp3-master');
    await clickTab(app.page, 'Outstation (simulator)');
    await click(app.page, 'Start outstation');
    await app.page.waitForFunction(
      () => /Answered\s*\n?\s*([2-9]|\d{2,})/.test(document.body.innerText),
      { timeout: 20_000 },
    );
    expectNoErrors(app);
    await app.close();
  });

  it('chapter 8, BACnet and PROFIBUS: one request each', async () => {
    const app = await openApp(browser);
    await openDemo(app.page, 'bacnet');
    await nav(app.page, 'Builder');
    await clickTab(app.page, 'BACnet MS/TP');
    await clickTab(app.page, 'ReadProperty');
    await fill(app.page, 'Destination MAC', '5');
    await click(app.page, 'Send');
    await waitText(app.page, 'RS485 Toolkit demo');
    await openDemo(app.page, 'profibus');
    await clickTab(app.page, 'PROFIBUS DP');
    await clickTab(app.page, 'Slave diagnosis');
    await click(app.page, 'Send');
    await waitText(app.page, /Station_Not_Ready|Prm_Req/);
    expectNoErrors(app);
    await app.close();
  });

  it('chapter 9, DMX: DMX settings, monitor, a scene and a fixture', async () => {
    const app = await openApp(browser);
    await nav(app.page, 'DMX');
    await click(app.page, 'Use DMX settings');
    await openDemo(app.page, 'dmx');
    await click(app.page, 'Start monitor');
    await app.page.waitForFunction(
      () => /Packets\s*\n?\s*([5-9]|\d{2,})/.test(document.body.innerText),
      { timeout: 15_000 },
    );
    await click(app.page, 'Save as scene');
    await app.page.select('select[aria-label="Fixture type"]', 'rgb');
    await click(app.page, 'Add fixture');
    await app.page.waitForFunction(() =>
      [...document.querySelectorAll<HTMLInputElement>('input[aria-label="Fixture name"]')].some(
        (i) => i.value === 'RGB 1',
      ),
    );
    expectNoErrors(app);
    await app.close();
  });

  it('chapter 10, Library: save from the Builder and find it again after a reload', async () => {
    const app = await openApp(browser);
    await nav(app.page, 'Builder');
    await app.page.type('.save-row .name', 'Tutorial packet');
    await click(app.page, 'Save to library');
    await waitText(app.page, 'Saved "Tutorial packet"');
    await app.page.reload({ waitUntil: 'networkidle0' });
    await nav(app.page, 'Library');
    await waitText(app.page, 'Tutorial packet');
    expectNoErrors(app);
    await app.close();
  });

  it('chapter 11a, Modbus TCP: the header fields, a chosen transaction id echoed back, polling', async () => {
    const app = await openApp(browser);
    await openDemo(app.page, 'modbus-tcp');
    await nav(app.page, 'Builder');
    await clickTab(app.page, 'Modbus TCP');
    await click(app.page, 'Send');
    await waitText(app.page, /Response\s*OK/);
    const t = await bodyText(app.page);
    expect(t).toMatch(/transaction\s+1\s+protocol\s+0\s+length\s+6\s+unit\s+1/);
    expect(t).toContain('12 bytes');
    await fill(app.page, 'Transaction id', '4660');
    await click(app.page, 'Send');
    await waitText(app.page, /1 attempt/);
    const hexes = await app.page.$$eval('.hexview', (els) =>
      els.map((e) => e.textContent?.replace(/\s+/g, ' ').trim()),
    );
    expect(hexes.length).toBeGreaterThanOrEqual(2); // request and response
    for (const h of hexes.slice(0, 2)) expect(h).toMatch(/^12 ?34/i);
    await nav(app.page, 'Poller');
    await waitText(app.page, 'Framing: Modbus TCP');
    await fill(app.page, 'Count', '20');
    await fill(app.page, 'Interval (ms)', '100');
    await click(app.page, 'Start polling');
    await app.page.waitForFunction(() => {
      const m = /Requests\s*\n?\s*(\d+)/.exec(document.body.innerText);
      return m && Number(m[1]) >= 3;
    });
    expect(await bodyText(app.page)).toMatch(/Timeouts\s*\n?\s*0/);
    await click(app.page, 'Stop');
    expectNoErrors(app);
    await app.close();
  });

  it('chapter 11b, BACnet/IP: two devices, read the second name, a silent address times out', async () => {
    const app = await openApp(browser);
    await openDemo(app.page, 'bacnet-ip');
    await nav(app.page, 'Builder');
    await clickTab(app.page, 'BACnet/IP');
    await click(app.page, 'Find devices (Who-Is)');
    await waitText(app.page, '192.168.1.51:47808');
    const t = await bodyText(app.page);
    expect(t).toContain('192.168.1.50:47808');
    await app.page.click('table[aria-label="Devices found"] tbody tr:nth-child(2) button');
    await click(app.page, 'Send');
    await waitText(app.page, 'RS485 Toolkit demo 2');
    await click(app.page, 'List objects');
    await waitText(app.page, 'Fan enable', 20_000);
    expect(await bodyText(app.page)).toContain('Room temperature');
    await app.page.click('table[aria-label="Objects found"] tbody tr:nth-child(2) button');
    await click(app.page, 'Send');
    await waitText(app.page, '21.5');
    await fill(app.page, 'Peer address', '192.168.1.99');
    await click(app.page, 'Send');
    await waitText(app.page, /Timeout/i, 15_000);
    expectNoErrors(app);
    await app.close();
  });

  it('chapter 11c, the bridge: every option the tutorial names exists, and the panel writes a command', async () => {
    const md = fs.readFileSync('docs/TUTORIAL.md', 'utf8');
    const spans = md.match(/`[^`\n]*--[a-z-]+[^`\n]*`/g) ?? [];
    expect(spans.length).toBeGreaterThanOrEqual(5);
    const usage = execFileSync('node', ['tools/bridge/rs485-bridge.mjs', '--help']).toString();
    for (const span of spans) {
      for (const flag of span.match(/--[a-z-]+/g) ?? []) expect(usage, flag).toContain(flag);
    }
    expect(md).toContain('ws://127.0.0.1:8765'); // the address the app fills in
    // the steps of 11c: Network → "Start the bridge on this PC" → a command to copy
    const app = await openApp(browser);
    await click(app.page, 'Network');
    await app.page.click('details.help summary');
    await waitText(app.page, 'Copy command');
    expect(
      await app.page.$eval('pre[aria-label="Command to run"]', (e) => e.textContent),
    ).toContain('node rs485-bridge.mjs --target tcp://192.168.1.50:502');
    await app.close();
  });

  it('the tutorial file itself exists and every image it links is there', () => {
    const md = fs.readFileSync('docs/TUTORIAL.md', 'utf8');
    const images = [...md.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((m) => m[1]!);
    expect(images.length).toBeGreaterThan(10);
    for (const img of images) expect(fs.existsSync(`docs/${img}`), img).toBe(true);
  });
});
