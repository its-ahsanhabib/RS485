import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'puppeteer-core';
import {
  bodyText,
  click,
  clickTab,
  expectNoErrors,
  fill,
  isDisabled,
  launch,
  valueOf,
  nav,
  openApp,
  openDemo,
  sleep,
  waitText,
} from './helpers';

let browser: Browser;
beforeAll(async () => (browser = await launch()));
afterAll(async () => browser?.close());

describe('DNP3 master', () => {
  it('polls the demo outstation: points, events, confirms, and the restart bit handled', async () => {
    const app = await openApp(browser);
    await openDemo(app.page, 'dnp3');
    await nav(app.page, 'DNP3');
    await click(app.page, 'Start polling');
    await waitText(app.page, 'Binary inputs');
    await waitText(app.page, 'Analog inputs');
    await app.page.waitForFunction(
      () => {
        const t = document.body.innerText;
        const ok = /Answered\s*\n?\s*(\d+)/.exec(t);
        const restarts = /Restarts seen\s*\n?\s*(\d+)/.exec(t);
        return ok && Number(ok[1]) >= 3 && restarts && Number(restarts[1]) >= 1;
      },
      { timeout: 20_000 },
    );
    const t = await bodyText(app.page);
    expect(t).toMatch(/Timeouts\s*\n?\s*0/);
    await click(app.page, 'Stop');
    await waitText(app.page, 'Start polling');
    expectNoErrors(app);
    await app.close();
  });

  it('refuses nonsense settings and a missing port, and says why', async () => {
    const app = await openApp(browser);
    await nav(app.page, 'DNP3');
    expect(await isDisabled(app.page, 'Start polling')).toBe(true); // no port
    await openDemo(app.page, 'dnp3');
    await fill(app.page, 'Master address', '10'); // same as the outstation
    await waitText(app.page, 'different addresses');
    expect(await isDisabled(app.page, 'Start polling')).toBe(true);
    expectNoErrors(app);
    await app.close();
  });
});

describe('DNP3 outstation', () => {
  it('answers the demo master, buffers events when points change, and generators run', async () => {
    const app = await openApp(browser);
    await openDemo(app.page, 'dnp3-master');
    await nav(app.page, 'DNP3');
    await clickTab(app.page, 'Outstation (simulator)');
    await click(app.page, 'Start outstation');
    await app.page.waitForFunction(
      () => {
        const m = /Answered\s*\n?\s*(\d+)/.exec(document.body.innerText);
        return m && Number(m[1]) >= 2;
      },
      { timeout: 20_000 },
    );
    // edit a binary point, and let a sine drive analog 0
    await app.page.click('.bin');
    expect(await app.page.$eval('.bin', (b) => b.getAttribute('aria-pressed'))).toBe('true');
    await app.page.select('select[aria-label="Source of Analog inputs 0"]', 'sine');
    await sleep(2500);
    const v = await app.page.$eval(
      'input[aria-label="Analog inputs 0"]',
      (i) => (i as HTMLInputElement).value,
    );
    expect(Number(v)).not.toBe(0);
    expect(
      await app.page.$eval(
        'input[aria-label="Analog inputs 0"]',
        (i) => (i as HTMLInputElement).disabled,
      ),
    ).toBe(true); // generated
    await click(app.page, 'Stop');
    expectNoErrors(app);
    await app.close();
  });

  it('keeps its settings after a reload', async () => {
    const app = await openApp(browser);
    await nav(app.page, 'DNP3');
    await clickTab(app.page, 'Outstation (simulator)');
    await fill(app.page, 'Link address', '25');
    await fill(app.page, 'Analog inputs', '3');
    await sleep(1200); // settings are saved a moment after a change
    await app.page.reload({ waitUntil: 'networkidle0' });
    await nav(app.page, 'DNP3');
    await clickTab(app.page, 'Outstation (simulator)');
    expect(await valueOf(app.page, 'Link address')).toBe('25');
    expect(await app.page.$$eval('input[aria-label^="Analog inputs "]', (x) => x.length)).toBe(3);
    expectNoErrors(app);
    await app.close();
  });
});

describe('DMX', () => {
  it('sends a universe on the loopback port; both BREAK methods can be chosen', async () => {
    const app = await openApp(browser);
    await nav(app.page, 'DMX');
    await click(app.page, 'Use DMX settings');
    await openDemo(app.page, 'loopback');
    await app.page.$eval('input[aria-label="Channel 1"]', (e) => {
      const i = e as HTMLInputElement;
      i.value = '200';
      i.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(app.page, 'Start sending');
    await app.page.waitForFunction(
      () =>
        /Sending · (\d+) packets/.test(document.body.innerText) &&
        Number(/Sending · (\d+) packets/.exec(document.body.innerText)![1]) >= 5,
      { timeout: 15_000 },
    );
    await click(app.page, 'Stop');
    await clickTab(app.page, 'BREAK: baud-rate trick');
    expect(
      await app.page.$eval('[role=tab][aria-selected=true][title^="Send a 0x00"]', (e) => !!e),
    ).toBe(true);
    expectNoErrors(app);
    await app.close();
  });

  it('the receive monitor decodes the demo DMX source, and a received packet becomes a scene', async () => {
    const app = await openApp(browser);
    await nav(app.page, 'DMX');
    await click(app.page, 'Use DMX settings');
    await openDemo(app.page, 'dmx');
    await click(app.page, 'Start monitor');
    await app.page.waitForFunction(
      () => {
        const m = /Packets\s*\n?\s*(\d+)/.exec(document.body.innerText);
        return m && Number(m[1]) >= 5;
      },
      { timeout: 15_000 },
    );
    const t = await bodyText(app.page);
    expect(t).toMatch(/Slots\s*\n?\s*24/);
    expect(t).toMatch(/Start code\s*\n?\s*0x00/);
    await click(app.page, 'Save as scene');
    await app.page.waitForFunction(() =>
      [...document.querySelectorAll<HTMLInputElement>('input[aria-label="Scene name"]')].some(
        (i) => i.value === 'Received',
      ),
    );
    expect(
      await app.page.$$eval('input[aria-label="Scene name"]', (x) =>
        x.map((i) => (i as HTMLInputElement).value),
      ),
    ).toContain('Received');
    await click(app.page, 'Stop monitor');
    expectNoErrors(app);
    await app.close();
  });

  it('scenes: save, change, jump back; fixtures get the next free address', async () => {
    const app = await openApp(browser);
    await nav(app.page, 'DMX');
    const set = (ch: number, v: number) =>
      app.page.$eval(
        `input[aria-label="Channel ${ch}"]`,
        (e, value) => {
          const i = e as HTMLInputElement;
          i.value = String(value);
          i.dispatchEvent(new Event('input', { bubbles: true }));
        },
        v,
      );
    await set(1, 200);
    await app.page.type('input[placeholder="Scene name"]', 'Warm');
    await click(app.page, 'Save current levels');
    await app.page.waitForSelector('input[aria-label="Scene name"]');
    await click(app.page, 'Blackout');
    expect(
      await app.page.$eval('input[aria-label="Channel 1"]', (e) => (e as HTMLInputElement).value),
    ).toBe('0');
    await click(app.page, 'Jump');
    await app.page.waitForFunction(
      () =>
        (document.querySelector('input[aria-label="Channel 1"]') as HTMLInputElement).value ===
        '200',
    );
    await app.page.select('select[aria-label="Fixture type"]', 'rgb');
    await click(app.page, 'Add fixture');
    await click(app.page, 'Add fixture');
    const addr = await app.page.$$eval('input[aria-label="Fixture name"]', (x) => x.length);
    expect(addr).toBe(2);
    expect(await bodyText(app.page)).not.toMatch(/overlaps/);
    expectNoErrors(app);
    await app.close();
  });
});
