import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer, {
  type Browser,
  type BrowserContext,
  type ElementHandle,
  type Page,
} from 'puppeteer-core';

export const BASE = 'http://127.0.0.1:4179/rs485-toolkit/';

const CANDIDATES = [
  process.env.CHROME_PATH,
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
];

export async function launch(): Promise<Browser> {
  const executablePath = CANDIDATES.filter(Boolean).find((p) => fs.existsSync(p!));
  if (!executablePath) throw new Error('Chrome not found. Set CHROME_PATH.');
  return puppeteer.launch({ executablePath, headless: true, args: ['--no-sandbox'] });
}

export interface App {
  page: Page;
  context: BrowserContext;
  /** Console errors and uncaught exceptions the page produced. A test fails if there are any. */
  errors: string[];
  close(): Promise<void>;
}

export interface OpenOptions {
  scheme?: 'light' | 'dark';
  width?: number;
  height?: number;
  /** Path under the app's base URL, e.g. `#share=…`. */
  hash?: string;
}

/** A fresh browser context (so empty IndexedDB and settings) with the app loaded. */
export async function openApp(browser: Browser, o: OpenOptions = {}): Promise<App> {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width: o.width ?? 1280, height: o.height ?? 900 });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: o.scheme ?? 'light' }]);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });
  await page.goto(BASE + (o.hash ?? ''), { waitUntil: 'networkidle0' });
  await page.waitForSelector('nav button');
  return {
    page,
    context,
    errors,
    close: () => context.close(),
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export { sleep };

/** Click the sidebar entry whose label starts with `label`. */
export async function nav(page: Page, label: string): Promise<void> {
  await page.evaluate((l) => {
    const b = [...document.querySelectorAll('nav button')].find((x) =>
      x.textContent?.trim().startsWith(l),
    ) as HTMLElement | undefined;
    if (!b) throw new Error(`no nav entry "${l}"`);
    b.click();
  }, label);
  await page.waitForFunction(
    (l) => document.querySelector('nav button.active')?.textContent?.trim().startsWith(l),
    {},
    label,
  );
}

/** Click a button (or any element matching `selector`) whose text starts with `text`; waits for it. */
export async function click(page: Page, text: string, selector = 'button'): Promise<void> {
  const handle = await page.waitForFunction(
    (s, t) =>
      [...document.querySelectorAll<HTMLElement>(s)].find(
        (e) =>
          e.textContent?.replace(/\s+/g, ' ').trim().startsWith(t) &&
          !(e as HTMLButtonElement).disabled &&
          e.offsetParent !== null,
      ) ?? false,
    { timeout: 10_000 },
    selector,
    text,
  );
  await (handle.asElement() as unknown as { click(): Promise<void> }).click();
}

export const clickTab = (page: Page, text: string) => click(page, text, '[role=tab]');

/** The page's visible text. */
export const bodyText = (page: Page): Promise<string> =>
  page.evaluate(() => document.body.innerText);

/** Wait until the page's text contains `needle` (a string or RegExp source). */
export async function waitText(
  page: Page,
  needle: string | RegExp,
  timeout = 15_000,
): Promise<void> {
  const src =
    needle instanceof RegExp ? needle.source : needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const flags = needle instanceof RegExp ? needle.flags : '';
  await page.waitForFunction(
    (s, f) => new RegExp(s, f).test(document.body.innerText),
    { timeout },
    src,
    flags,
  );
}

export async function waitGone(page: Page, needle: string, timeout = 10_000): Promise<void> {
  await page.waitForFunction((n) => !document.body.innerText.includes(n), { timeout }, needle);
}

/** Choose a demo port from the top bar and open it. */
export async function openDemo(page: Page, kind: string): Promise<void> {
  // already connected (to another demo)? disconnect first
  if (await page.$('.status.connected')) {
    await click(page, 'Disconnect');
    await page.waitForSelector('select[aria-label="Demo port type"]');
  }
  await page.select('select[aria-label="Demo port type"]', kind);
  await click(page, 'Open demo');
  await page.waitForFunction(() =>
    document.querySelector('.status')?.textContent?.includes('Connected'),
  );
}

/** Text of an element matching `selector`. */
export const textOf = (page: Page, selector: string): Promise<string> =>
  page.$eval(selector, (e) => (e as HTMLElement).innerText);

/** Type into the input labelled (by its `<label>` text or `aria-label`) `label`. */
export async function fill(page: Page, label: string, value: string): Promise<void> {
  const handle = await page.evaluateHandle((l) => {
    const labels = [...document.querySelectorAll('label')];
    const byLabel = labels.find((x) => x.textContent?.replace(/\s+/g, ' ').trim().startsWith(l));
    const el =
      byLabel?.querySelector('input,select,textarea') ??
      (byLabel?.htmlFor ? document.getElementById(byLabel.htmlFor) : null) ??
      document.querySelector(`[aria-label="${l}"]`);
    return el;
  }, label);
  const el = handle.asElement() as ElementHandle<Element> | null;
  if (!el) throw new Error(`no input "${label}"`);
  await el.click({ clickCount: 3 });
  await el.type(value);
  await page.keyboard.press('Tab');
}

/** A temporary file that is deleted when the process exits. */
export function tempFile(name: string, content: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs485-e2e-'));
  const file = path.join(dir, name);
  fs.writeFileSync(file, content);
  return file;
}

/** Fail the test with the page's own errors, if there were any. */
export function expectNoErrors(app: App): void {
  if (app.errors.length) throw new Error(`The page reported errors:\n${app.errors.join('\n')}`);
}

/** Is the (visible) button whose text starts with `text` disabled? */
export function isDisabled(page: Page, text: string): Promise<boolean> {
  return page.evaluate((t) => {
    const b = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (x) => x.textContent?.replace(/\s+/g, ' ').trim().startsWith(t) && x.offsetParent !== null,
    );
    if (!b) throw new Error(`no button "${t}"`);
    return b.disabled;
  }, text);
}

/** Current value of the input labelled `label`. */
export function valueOf(page: Page, label: string): Promise<string> {
  return page.evaluate((l) => {
    const lab = [...document.querySelectorAll('label')].find((x) =>
      x.textContent?.replace(/\s+/g, ' ').trim().startsWith(l),
    );
    const el = lab?.querySelector('input,select,textarea') as HTMLInputElement | null;
    if (!el) throw new Error(`no input "${l}"`);
    return el.value;
  }, label);
}
