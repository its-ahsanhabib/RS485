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
  sleep,
  tempFile,
  waitText,
} from './helpers';

let browser: Browser;
beforeAll(async () => (browser = await launch()));
afterAll(async () => browser?.close());

const MAP_CSV = [
  'slave,table,reg,name,type,wordOrder,scale,offset,unit,plot,length',
  '1,holding,0,Pressure,u16,,0.1,,kPa,true,',
  '1,holding,1,Flow,u16,,0.1,,kPa,true,',
  '1,holding,2,Counter,u16,,,,n,false,',
].join('\n');

/** Import the CSV as a register map and select it in the job form. */
async function useMap(page: import('puppeteer-core').Page) {
  const input = await page.waitForSelector('.editor input[type=file]');
  await input!.uploadFile(tempFile('meter.csv', MAP_CSV));
  await page.waitForFunction(() =>
    [...document.querySelectorAll('select[aria-label="Register map"] option')].some((o) =>
      o.textContent?.startsWith('meter'),
    ),
  );
  const value = await page.$eval(
    'select[aria-label="Register map"]',
    (sel) =>
      (
        [...(sel as HTMLSelectElement).options].find((o) =>
          o.textContent?.startsWith('meter'),
        ) as HTMLOptionElement
      ).value,
  );
  await page.select('select[aria-label="Register map"]', value);
}

describe('Poller', () => {
  it('polls the demo slave: statistics grow, values appear, Stop ends it', async () => {
    const app = await openApp(browser);
    await openDemo(app.page, 'modbus');
    await nav(app.page, 'Poller');
    await fill(app.page, 'Count', '20');
    await fill(app.page, 'Interval (ms)', '100');
    await click(app.page, 'Start polling');
    await waitText(app.page, 'Stop');
    await app.page.waitForFunction(() => {
      const m = /Requests\s*\n?\s*(\d+)/.exec(document.body.innerText);
      return m && Number(m[1]) >= 5;
    });
    const t = await bodyText(app.page);
    expect(t).toMatch(/Timeouts\s*\n?\s*0/);
    await click(app.page, 'Stop');
    await waitText(app.page, 'Start polling');
    expectNoErrors(app);
    await app.close();
  });

  it('a register map names and scales the values', async () => {
    const app = await openApp(browser);
    await openDemo(app.page, 'modbus');
    await nav(app.page, 'Poller');
    await useMap(app.page);
    await fill(app.page, 'Count', '5');
    await click(app.page, 'Start polling');
    await app.page.waitForFunction(() => /Flow[\s\S]*kPa/.test(document.body.innerText));
    await click(app.page, 'Stop');
    expectNoErrors(app);
    await app.close();
  });

  it('refuses to start with no port', async () => {
    const app = await openApp(browser);
    await nav(app.page, 'Poller');
    expect(await app.page.$eval('.runbar .primary', (b) => (b as HTMLButtonElement).disabled)).toBe(
      true,
    );
    await app.close();
  });
});

describe('Plot', () => {
  it('draws the polled values live, with a legend, and can pause', async () => {
    const app = await openApp(browser);
    await openDemo(app.page, 'modbus');
    await nav(app.page, 'Poller');
    await useMap(app.page);
    await fill(app.page, 'Count', '5');
    await fill(app.page, 'Interval (ms)', '100');
    await click(app.page, 'Start polling');
    await sleep(1500);
    await nav(app.page, 'Plot');
    await waitText(app.page, 'Pressure');
    await app.page.waitForSelector('.uplot canvas');
    await clickTab(app.page, '10 s');
    await click(app.page, 'Pause');
    await waitText(app.page, 'Resume');
    expectNoErrors(app);
    await app.close();
  });
});

describe('Sniffer', () => {
  it('decodes the demo bus: frames, pairing, the inspector, and a saved capture', async () => {
    const app = await openApp(browser);
    await openDemo(app.page, 'bus');
    await nav(app.page, 'Sniffer');
    await waitText(app.page, 'Passive: never transmits');
    await click(app.page, 'Start sniffing', '.controls button');
    await app.page.waitForFunction(() => document.querySelectorAll('.trow').length >= 8, {
      timeout: 20_000,
    });
    // the protocol cannot change while sniffing
    expect(
      await app.page.$eval(
        '[role=tablist][aria-label=Protocol] [role=tab]',
        (b) => (b as HTMLButtonElement).disabled,
      ),
    ).toBe(true);
    const t = await bodyText(app.page);
    expect(t).toMatch(/Read Holding Registers/);
    expect(t).toMatch(/response/);
    // click a response: the inspector opens
    await app.page.evaluate(() =>
      (document.querySelector('.trow.response') as HTMLElement).click(),
    );
    await waitText(app.page, 'Frame #');
    await click(app.page, 'Stop and save');
    await waitText(app.page, 'Start sniffing');
    // the capture is offered for viewing
    await app.page.waitForFunction(() => document.querySelectorAll('select option').length > 20);
    await nav(app.page, 'Library');
    await clickTab(app.page, 'Captures');
    await waitText(app.page, /Captures \(1\)/);
    expectNoErrors(app);
    await app.close();
  });

  it('offers every protocol and a raw mode', async () => {
    const app = await openApp(browser);
    await nav(app.page, 'Sniffer');
    const labels = await app.page.$$eval('[role=tablist][aria-label=Protocol] [role=tab]', (b) =>
      b.map((x) => x.textContent?.trim()),
    );
    expect(labels).toEqual([
      'Modbus RTU',
      'Modbus TCP',
      'Raw frames (by silence)',
      'DNP3 (serial)',
      'BACnet MS/TP',
      'BACnet/IP',
      'PROFIBUS DP',
    ]);
    await clickTab(app.page, 'DNP3 (serial)');
    await waitText(app.page, 'Outstation');
    expectNoErrors(app);
    await app.close();
  });
});

describe('Simulator', () => {
  it('answers the demo master from its register table', async () => {
    const app = await openApp(browser);
    await openDemo(app.page, 'master');
    await nav(app.page, 'Simulator');
    await click(app.page, 'Load demo data');
    await click(app.page, 'Start simulator');
    await app.page.waitForFunction(
      () => {
        const m = /Answered\s*\n?\s*(\d+)/.exec(document.body.innerText);
        return m && Number(m[1]) >= 2;
      },
      { timeout: 20_000 },
    );
    await clickTab(app.page, 'Input registers');
    await click(app.page, 'Stop');
    expectNoErrors(app);
    await app.close();
  });
});
