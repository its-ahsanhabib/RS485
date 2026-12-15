import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'puppeteer-core';
import { bodyText, expectNoErrors, launch, nav, openApp, sleep, waitText } from './helpers';

let browser: Browser;
beforeAll(async () => (browser = await launch()));
afterAll(async () => browser?.close());

const ctrlK = async (page: Page) => {
  await page.keyboard.down('Control');
  await page.keyboard.press('k');
  await page.keyboard.up('Control');
};
const paletteOpen = (page: Page) =>
  page.evaluate(
    () =>
      (document.querySelector('dialog[aria-label="Command palette"]') as HTMLDialogElement).open,
  );
const options = (page: Page) =>
  page.$$eval('[role=option]', (o) => o.map((x) => x.textContent?.replace(/\s+/g, ' ').trim()));

describe('Command palette', () => {
  it('Ctrl+K opens it, typing filters, Enter runs the first match, Esc closes', async () => {
    const app = await openApp(browser);
    await ctrlK(app.page);
    expect(await paletteOpen(app.page)).toBe(true);
    expect((await options(app.page)).some((o) => o?.startsWith('Go to Builder'))).toBe(true);
    await app.page.keyboard.type('go sniffer');
    expect((await options(app.page))[0]).toMatch(/^Go to Sniffer/);
    await app.page.keyboard.press('Enter');
    await app.page.waitForFunction(() =>
      document.querySelector('nav button.active')?.textContent?.trim().startsWith('Sniffer'),
    );
    expect(await paletteOpen(app.page)).toBe(false);
    await ctrlK(app.page);
    await app.page.keyboard.press('Escape');
    await app.page.waitForFunction(
      () =>
        !(document.querySelector('dialog[aria-label="Command palette"]') as HTMLDialogElement).open,
    );
    expectNoErrors(app);
    await app.close();
  });

  it('opens a demo port, then offers Disconnect instead of Connect', async () => {
    const app = await openApp(browser);
    await ctrlK(app.page);
    await app.page.keyboard.type('dnp3 outstation');
    await app.page.keyboard.press('Enter');
    await waitText(app.page, 'Connected · Demo (DNP3 outstation)');
    await ctrlK(app.page);
    await app.page.keyboard.type('disconnect');
    expect((await options(app.page))[0]).toBe('Disconnect Connection');
    await app.page.keyboard.press('Enter');
    await waitText(app.page, 'Disconnected');
    await ctrlK(app.page);
    await app.page.keyboard.type('disconnect');
    expect(await options(app.page)).toEqual(['No command matches “disconnect”.']);
    await app.page.keyboard.press('Escape');
    expectNoErrors(app);
    await app.close();
  });

  it('works from inside a text box, switches theme, picks a protocol, and arrows move the selection', async () => {
    const app = await openApp(browser);
    await nav(app.page, 'Terminal');
    await app.page.focus('input[aria-label="Data to send"]');
    await ctrlK(app.page);
    expect(await paletteOpen(app.page)).toBe(true);
    await app.page.keyboard.type('theme dark');
    await app.page.keyboard.press('Enter');
    await app.page.waitForFunction(
      () => document.documentElement.getAttribute('data-theme') === 'dark',
    );
    await ctrlK(app.page);
    await app.page.keyboard.type('builder dnp3');
    await app.page.keyboard.press('ArrowDown');
    await app.page.keyboard.press('ArrowUp');
    await app.page.keyboard.press('Enter');
    await waitText(app.page, 'DNP3 (serial) builder');
    await sleep(100);
    expect(await bodyText(app.page)).toContain('Outstation address');
    expectNoErrors(app);
    await app.close();
  });

  it('the top bar button opens it too, and Ctrl+K again closes it', async () => {
    const app = await openApp(browser);
    await app.page.click('button[aria-label="Open the command palette"]');
    expect(await paletteOpen(app.page)).toBe(true);
    await ctrlK(app.page);
    await app.page.waitForFunction(
      () =>
        !(document.querySelector('dialog[aria-label="Command palette"]') as HTMLDialogElement).open,
    );
    await app.close();
  });
});
