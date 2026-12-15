import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'puppeteer-core';
import { bodyText, click, expectNoErrors, launch, nav, openApp, sleep, waitText } from './helpers';

let browser: Browser;
beforeAll(async () => (browser = await launch()));
afterAll(async () => browser?.close());

const MODES = [
  'Terminal',
  'Builder',
  'Poller',
  'Sniffer',
  'Plot',
  'Simulator',
  'DNP3',
  'DMX',
  'Library',
  'Help',
];

describe('the app shell', () => {
  it('loads with no errors, a title, and every page in the sidebar', async () => {
    const app = await openApp(browser);
    expect(await app.page.title()).toContain('RS485');
    const labels = await app.page.$$eval('nav button', (b) =>
      b.map((x) => x.textContent?.trim() ?? ''),
    );
    expect(labels.map((l) => l.replace(' (exp.)', ''))).toEqual(MODES);
    expectNoErrors(app);
    await app.close();
  });

  it('every page opens without errors, from the sidebar and with Alt+number', async () => {
    const app = await openApp(browser);
    for (const m of MODES) await nav(app.page, m);
    await nav(app.page, 'Terminal');
    for (const [i, m] of MODES.entries()) {
      await app.page.keyboard.down('Alt');
      await app.page.keyboard.press(`Digit${(i + 1) % 10}` as never);
      await app.page.keyboard.up('Alt');
      await app.page.waitForFunction(
        (l) => document.querySelector('nav button.active')?.textContent?.trim().startsWith(l),
        {},
        m,
      );
    }
    expectNoErrors(app);
    await app.close();
  });

  it('every button, field and select on every page has an accessible name', async () => {
    const app = await openApp(browser);
    const bad: string[] = [];
    for (const m of MODES) {
      await nav(app.page, m);
      await sleep(150);
      const found = await app.page.evaluate(() => {
        const name = (el: Element): string => {
          const e = el as HTMLElement & { labels?: NodeListOf<HTMLLabelElement> };
          const aria = e.getAttribute('aria-label') || e.getAttribute('title');
          if (aria?.trim()) return aria.trim();
          const by = e.getAttribute('aria-labelledby');
          if (by && document.getElementById(by)?.textContent?.trim()) return 'x';
          if (e.labels && e.labels.length) return e.labels[0]!.textContent?.trim() ?? '';
          if (e.closest('label')?.textContent?.trim()) return 'x';
          return (e.textContent ?? '').trim() || (e.getAttribute('placeholder') ?? '').trim();
        };
        return [
          ...document.querySelectorAll(
            'main button, main input, main select, main textarea, header button, header select, nav button',
          ),
        ]
          .filter((e) => (e as HTMLElement).offsetParent !== null)
          .filter((e) => (e as HTMLInputElement).type !== 'hidden')
          .filter((e) => !name(e))
          .map(
            (e) =>
              `${e.tagName.toLowerCase()}${e.className ? '.' + String(e.className).split(' ')[0] : ''}`,
          );
      });
      for (const f of found) bad.push(`${m}: ${f}`);
    }
    expect(bad).toEqual([]);
    await app.close();
  });

  it('the theme can be switched and is remembered after a reload', async () => {
    const app = await openApp(browser);
    await app.page.click('button[aria-label^="Theme"]'); // system → light
    await app.page.click('button[aria-label^="Theme"]'); // → dark
    expect(await app.page.evaluate(() => document.documentElement.getAttribute('data-theme'))).toBe(
      'dark',
    );
    await app.page.reload({ waitUntil: 'networkidle0' });
    expect(await app.page.evaluate(() => document.documentElement.getAttribute('data-theme'))).toBe(
      'dark',
    );
    expectNoErrors(app);
    await app.close();
  });

  it('the page you were on and a collapsed card are remembered after a reload', async () => {
    const app = await openApp(browser);
    await nav(app.page, 'Builder');
    await click(app.page, 'Library', '.toggle'); // collapse the Library card
    await app.page.reload({ waitUntil: 'networkidle0' });
    await app.page.waitForSelector('nav button.active');
    expect(await app.page.$eval('nav button.active', (e) => e.textContent?.trim())).toBe('Builder');
    const expanded = await app.page.$$eval('.toggle', (b) =>
      b.map((x) => `${x.textContent?.trim()}:${x.getAttribute('aria-expanded')}`),
    );
    expect(expanded).toContain('Library:false');
    expect(expanded).toContain('Request frame:true');
    expectNoErrors(app);
    await app.close();
  });

  it('? opens the shortcuts list and Escape closes it', async () => {
    const app = await openApp(browser);
    await app.page.keyboard.press('?');
    await waitText(app.page, 'Keyboard shortcuts');
    expect(await bodyText(app.page)).toContain('Command palette');
    await app.page.keyboard.press('Escape');
    await app.page.waitForFunction(() => !document.querySelector('dialog[open]'));
    await app.close();
  });

  it('the Help page explains wiring, adapters and troubleshooting', async () => {
    const app = await openApp(browser);
    await nav(app.page, 'Help');
    const t = await bodyText(app.page);
    for (const s of ['Wiring', 'Troubleshooting', 'Privacy']) expect(t).toContain(s);
    expectNoErrors(app);
    await app.close();
  });

  it('works on a narrow screen: the sidebar is still reachable', async () => {
    const app = await openApp(browser, { width: 700, height: 900 });
    await nav(app.page, 'Builder');
    expect(await bodyText(app.page)).toContain('Request frame');
    const overflow = await app.page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
    await app.close();
  });

  it('is an installable offline app: a service worker serves it with no network', async () => {
    const app = await openApp(browser);
    await app.page.evaluate(async () => {
      for (let i = 0; i < 50; i++) {
        const r = await navigator.serviceWorker.getRegistration();
        if (r?.active) return;
        await new Promise((res) => setTimeout(res, 200));
      }
      throw new Error('no active service worker');
    });
    await sleep(1500); // let the precache finish
    await app.page.setOfflineMode(true);
    await app.page.reload({ waitUntil: 'load' });
    await app.page.waitForSelector('nav button');
    expect(await bodyText(app.page)).toContain('RS485 Toolkit');
    await app.page.setOfflineMode(false);
    await app.close();
  });
});
