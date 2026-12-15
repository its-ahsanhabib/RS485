import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'puppeteer-core';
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
beforeAll(async () => (browser = await launch()));
afterAll(async () => browser?.close());

describe('Terminal', () => {
  it('sends hex on the loopback demo, shows TX and the echoed RX, then pauses and clears', async () => {
    const app = await openApp(browser);
    await openDemo(app.page, 'loopback');
    await nav(app.page, 'Terminal');
    await app.page.type('input[aria-label="Data to send"]', '01 03 00 00 00 0A');
    await app.page.keyboard.press('Enter');
    await waitText(app.page, /TX[\s\S]*RX/);
    const t = await bodyText(app.page);
    expect(t.match(/01 03 00 00 00 0A/g)?.length).toBeGreaterThanOrEqual(2); // sent and echoed
    await click(app.page, 'Pause');
    await waitText(app.page, 'Resume');
    await click(app.page, 'Resume');
    await click(app.page, 'Clear');
    await waitText(app.page, '0 lines');
    expectNoErrors(app);
    await app.close();
  });

  it('appends the Modbus CRC when asked', async () => {
    const app = await openApp(browser);
    await openDemo(app.page, 'loopback');
    await nav(app.page, 'Terminal');
    await app.page.select('.opts label:nth-child(1) select', 'crc16-modbus');
    await app.page.type('input[aria-label="Data to send"]', '01 03 00 00 00 0A');
    await app.page.keyboard.press('Enter');
    await waitText(app.page, '01 03 00 00 00 0A C5 CD');
    expectNoErrors(app);
    await app.close();
  });

  it('refuses to send with no port, and says so', async () => {
    const app = await openApp(browser);
    await nav(app.page, 'Terminal');
    await waitText(app.page, 'Connect a port');
    expect(
      await app.page.$eval('button[type=submit]', (b) => (b as HTMLButtonElement).disabled),
    ).toBe(true);
    await app.close();
  });
});

describe('Builder', () => {
  it('Modbus: builds a request with the right CRC, sends it, and decodes the answer', async () => {
    const app = await openApp(browser);
    await openDemo(app.page, 'modbus');
    await nav(app.page, 'Builder');
    await waitText(app.page, 'Read Holding Registers: start 0, count 10');
    await click(app.page, 'Send');
    await waitText(app.page, /1 attempt/);
    const t = await bodyText(app.page);
    expect(t).toMatch(/Response\s*OK/);
    expect(t).toContain('Read Holding Registers');
    expectNoErrors(app);
    await app.close();
  });

  it('Modbus: another function code (chips), and an out-of-range value is flagged', async () => {
    const app = await openApp(browser);
    await openDemo(app.page, 'modbus');
    await nav(app.page, 'Builder');
    await clickTab(app.page, '06 Write Single Register');
    await waitText(app.page, 'Write Single Register');
    await fill(app.page, 'Slave address', '999');
    await waitText(app.page, /1.?247|between|must be/i);
    expect(
      await app.page.$eval('.send-row .primary', (b) => (b as HTMLButtonElement).disabled),
    ).toBe(true);
    expectNoErrors(app);
    await app.close();
  });

  it('switching protocol tabs keeps each form: DNP3, BACnet MS/TP and PROFIBUS DP all answer', async () => {
    const app = await openApp(browser);
    const cases: Array<[string, string, string, string]> = [
      ['dnp3', 'DNP3 (serial)', 'Integrity poll', 'RESPONSE'],
      ['bacnet', 'BACnet MS/TP', 'Who-Is', 'MS/TP: Token'],
      ['profibus', 'PROFIBUS DP', 'Request FDL status', 'OK (slave)'],
    ];
    for (const [demo, tab, option, expected] of cases) {
      await openDemo(app.page, demo);
      await nav(app.page, 'Builder');
      await clickTab(app.page, tab);
      await waitText(app.page, option);
      if (demo === 'profibus') {
        await clickTab(app.page, 'Request FDL status');
        await click(app.page, 'Send');
        await waitText(app.page, expected);
      } else if (demo === 'dnp3') {
        await click(app.page, 'Send');
        await waitText(app.page, expected);
        expect(await bodyText(app.page)).toMatch(/Binary input|Analog input/);
      } else {
        // a broadcast Who-Is gets no answer; ReadProperty does
        await clickTab(app.page, 'ReadProperty');
        await fill(app.page, 'Destination MAC', '5');
        await click(app.page, 'Send');
        await waitText(app.page, 'RS485 Toolkit demo'); // the device's answer: its object name
      }
    }
    expectNoErrors(app);
    await app.close();
  });

  it('saves a frame to the Library, where it shows up', async () => {
    const app = await openApp(browser);
    await nav(app.page, 'Builder');
    await app.page.type('.save-row .name', 'My first packet');
    await click(app.page, 'Save to library');
    await waitText(app.page, 'Saved "My first packet"');
    await nav(app.page, 'Library');
    await waitText(app.page, 'My first packet');
    expectNoErrors(app);
    await app.close();
  });
});
