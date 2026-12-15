import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'puppeteer-core';
import {
  bodyText,
  click,
  clickTab,
  expectNoErrors,
  launch,
  nav,
  openApp,
  sleep,
  tempFile,
  waitText,
} from './helpers';

let browser: Browser;
beforeAll(async () => (browser = await launch()));
afterAll(async () => browser?.close());

const NOW = '2026-12-15T13:50:00.000Z';
const doc = {
  schema: 'rs485kit/2',
  packets: [
    {
      id: 'a1',
      name: 'Read meter block',
      protocol: 'modbus-rtu',
      fields: { slave: 1, fc: 3, start: 0, count: 10 },
      hex: '01 03 00 00 00 0A C5 CD',
      tags: ['meter'],
      notes: '',
      createdAt: NOW,
      updatedAt: NOW,
    },
    {
      id: 'a2',
      name: 'Set pump speed',
      protocol: 'modbus-rtu',
      fields: { slave: 2, fc: 6, start: 10, value: 1000 },
      hex: '02 06 00 0A 03 E8 A9 A6',
      tags: ['pump'],
      notes: '',
      createdAt: NOW,
      updatedAt: NOW,
    },
  ],
};

describe('Library', () => {
  it('imports a JSON export (merge), lists and filters the packets, and survives a reload', async () => {
    const app = await openApp(browser);
    await nav(app.page, 'Library');
    const input = await app.page.waitForSelector('input[type=file]');
    await input!.uploadFile(tempFile('export.json', JSON.stringify(doc)));
    await waitText(app.page, 'Contains:');
    await app.page.evaluate(() =>
      (
        [...document.querySelectorAll('dialog[open] .actions button')].find((b) =>
          b.textContent?.includes('Merge'),
        ) as HTMLElement
      ).click(),
    );
    await waitText(app.page, 'Read meter block');
    expect(await bodyText(app.page)).toContain('Set pump speed');
    await app.page.type('input[type=search]', 'pump');
    await app.page.waitForFunction(() => !document.body.innerText.includes('Read meter block'));
    expect(await bodyText(app.page)).toContain('Set pump speed');
    await app.page.reload({ waitUntil: 'networkidle0' });
    await nav(app.page, 'Library');
    await waitText(app.page, 'Read meter block');
    expectNoErrors(app);
    await app.close();
  });

  it('rejects a file that is not an export, with a reason', async () => {
    const app = await openApp(browser);
    await nav(app.page, 'Library');
    const input = await app.page.waitForSelector('input[type=file]');
    await input!.uploadFile(tempFile('bad.json', '{"schema":"nope"}'));
    await waitText(app.page, "can't be imported");
    await click(app.page, 'Close');
    expectNoErrors(app);
    await app.close();
  });

  it('a share link carries a packet to another browser, which asks before adding it', async () => {
    const a = await openApp(browser);
    await nav(a.page, 'Library');
    const input = await a.page.waitForSelector('input[type=file]');
    await input!.uploadFile(tempFile('export.json', JSON.stringify(doc)));
    await waitText(a.page, 'Contains:');
    await a.page.evaluate(() =>
      (
        [...document.querySelectorAll('dialog[open] .actions button')].find((b) =>
          b.textContent?.includes('Merge'),
        ) as HTMLElement
      ).click(),
    );
    await waitText(a.page, 'Read meter block');
    await a.context.overridePermissions(a.page.url().split('#')[0]!, [
      'clipboard-read',
      'clipboard-write',
    ]);
    await click(a.page, 'Share');
    // copied to the clipboard, or shown for copying when the browser refuses
    await sleep(500);
    let link = await a.page.evaluate(() => navigator.clipboard.readText().catch(() => ''));
    if (!link.includes('#share='))
      link = await a.page.$eval(
        'dialog[open] input[aria-label=Link]',
        (i) => (i as HTMLInputElement).value,
      );
    expect(link).toContain('#share=v1.');
    await a.close();

    const b = await openApp(browser, { hash: link.slice(link.indexOf('#')) });
    await waitText(b.page, 'Add from');
    await click(b.page, 'Add to my library');
    await nav(b.page, 'Library');
    await waitText(b.page, 'Read meter block');
    expectNoErrors(b);
    await b.close();
  });

  it('a damaged share link is refused without breaking the app', async () => {
    const app = await openApp(browser, { hash: '#share=v1.not-a-real-payload' });
    await waitText(app.page, /can't be imported|not a valid|damaged|Close/i);
    await app.close();
  });

  it('Custom protocols: a template can be saved and then appears as a Builder tab', async () => {
    const app = await openApp(browser);
    await nav(app.page, 'Library');
    await clickTab(app.page, 'Protocols');
    await click(app.page, 'New from template');
    await click(app.page, 'Save protocol');
    await sleep(500);
    await nav(app.page, 'Builder');
    const tabs = await app.page.$$eval('[role=tablist][aria-label=Protocol] [role=tab]', (b) =>
      b.map((x) => x.textContent?.trim()),
    );
    expect(tabs.length).toBeGreaterThan(7);
    expectNoErrors(app);
    await app.close();
  });
});
