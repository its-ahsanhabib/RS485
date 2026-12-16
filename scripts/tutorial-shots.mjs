/**
 * Regenerates docs/tutorial/*.png: the screenshots of docs/TUTORIAL.md, with numbered call-outs.
 *
 *   npm run build && npm run preview     # in one terminal
 *   node scripts/tutorial-shots.mjs      # in another  (needs Chrome; set CHROME_PATH if not found)
 */
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';

const url = process.argv[2] ?? 'http://localhost:4173/rs485-toolkit/';
const out = process.argv[3] ?? 'docs/tutorial';
const chrome = [
  process.env.CHROME_PATH,
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
]
  .filter(Boolean)
  .find((p) => fs.existsSync(p));
if (!chrome) throw new Error('Chrome not found. Set CHROME_PATH.');
fs.mkdirSync(out, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({
  executablePath: chrome,
  headless: true,
  args: ['--no-sandbox'],
});

async function newPage(width = 1200, height = 760) {
  // a fresh browser context each time: no settings or saved data from an earlier screenshot
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width, height });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
  await page.goto(url, { waitUntil: 'networkidle0' });
  return page;
}
const nav = async (page, label) => {
  await page.evaluate(
    (l) =>
      [...document.querySelectorAll('nav button')]
        .find((b) => b.textContent.trim().startsWith(l))
        .click(),
    label,
  );
  await sleep(350); // let the page render
};
const click = async (page, text, sel = 'button') => {
  const h = await page.waitForFunction(
    (s, t) =>
      [...document.querySelectorAll(s)].find(
        (e) =>
          e.textContent.replace(/\s+/g, ' ').trim().startsWith(t) && !e.disabled && e.offsetParent,
      ),
    { timeout: 10000 },
    sel,
    text,
  );
  await h.asElement().click();
};
const tab = (page, text) => click(page, text, '[role=tab]');
const demo = async (page, kind) => {
  if (await page.$('.status.connected')) {
    await click(page, 'Disconnect');
    await page.waitForSelector('select[aria-label="Demo port type"]');
  }
  await page.select('select[aria-label="Demo port type"]', kind);
  await click(page, 'Open demo');
  await sleep(300);
};
const field = async (page, label, value) => {
  const h = await page.evaluateHandle((l) => {
    const lab = [...document.querySelectorAll('label')].find((x) =>
      x.textContent.replace(/\s+/g, ' ').trim().startsWith(l),
    );
    return (
      lab?.querySelector('input,select') ??
      (lab?.htmlFor ? document.getElementById(lab.htmlFor) : null) ??
      document.querySelector(`[aria-label="${l}"]`)
    );
  }, label);
  const el = h.asElement();
  await el.click({ clickCount: 3 });
  await el.type(String(value));
  await page.keyboard.press('Tab');
};

/** Numbered red circles next to elements: [selector | {sel, text}, n]. */
async function callouts(page, items) {
  await page.evaluate((list) => {
    document.querySelectorAll('.tut-cc').forEach((e) => e.remove());
    for (const [target, n] of list) {
      const sel = typeof target === 'string' ? target : target.sel;
      const text = typeof target === 'string' ? null : target.text;
      const opt = typeof target === 'string' ? null : target.hasOption;
      const el = [...document.querySelectorAll(sel)].find(
        (e) =>
          e.offsetParent !== null &&
          (!text || e.textContent.replace(/\s+/g, ' ').trim().startsWith(text)) &&
          (!opt || [...e.options].some((o) => o.textContent.trim() === opt)),
      );
      if (!el) throw new Error(`call-out target not found: ${sel} ${text ?? ''}`);
      const r = el.getBoundingClientRect();
      const d = document.createElement('div');
      d.className = 'tut-cc';
      d.textContent = String(n);
      d.style.cssText = `position:fixed;z-index:99999;left:${Math.max(2, r.left - 12)}px;top:${Math.max(2, r.top - 12)}px;width:24px;height:24px;border-radius:50%;background:#dc2626;color:#fff;font:700 14px/24px sans-serif;text-align:center;box-shadow:0 1px 4px rgb(0 0 0/.4);pointer-events:none`;
      document.body.appendChild(d);
      el.style.outline = '2px solid #dc2626';
      el.style.outlineOffset = '1px';
    }
  }, items);
}
const shot = async (page, name) => {
  await page.screenshot({ path: `${out}/${name}.png` });
  console.log('wrote', name);
};

const mapFile = 'docs/tutorial/meter-map.csv';

// 1 ---- the top bar and sidebar --------------------------------------------------------------------------
{
  const page = await newPage();
  await callouts(page, [
    [{ sel: 'button', text: 'Connect' }, 1],
    ['select[aria-label="Demo port type"]', 2],
    [{ sel: 'button', text: 'Open demo' }, 3],
    [{ sel: 'header select', hasOption: '9600' }, 4],
    ['button[aria-label="Open the command palette"]', 5],
    ['button[aria-label^="Theme"]', 6],
    ['nav', 7],
  ]);
  await shot(page, 't01-overview');
  await page.close();
}

// 2 ---- terminal -----------------------------------------------------------------------------------------
{
  const page = await newPage();
  await demo(page, 'loopback');
  await nav(page, 'Terminal');
  await page.select('.opts label:nth-child(1) select', 'crc16-modbus');
  await page.type('input[aria-label="Data to send"]', '01 03 00 00 00 0A');
  await page.keyboard.press('Enter');
  await sleep(500);
  await callouts(
    page,
    [
      ['input[aria-label="Data to send"]', 1],
      ['.opts label:nth-child(1) select', 2],
      ['button[type=submit]', 3],
      ['.log, .lines, .tbody', 4],
    ].filter(Boolean),
  );
  await shot(page, 't02-terminal');
  await page.close();
}

// 3 ---- builder ------------------------------------------------------------------------------------------
{
  const page = await newPage(1200, 900);
  await demo(page, 'modbus');
  await nav(page, 'Builder');
  await sleep(300);
  await callouts(page, [
    ['[role=tablist][aria-label=Protocol]', 1],
    ['[role=tablist][aria-label=Function]', 2],
    ['.hexview', 3],
    [{ sel: 'button', text: 'Send' }, 4],
  ]);
  await shot(page, 't03-builder');
  await page.evaluate(() => document.querySelectorAll('.tut-cc').forEach((e) => e.remove()));
  await page.reload({ waitUntil: 'networkidle0' });
  await demo(page, 'modbus');
  await nav(page, 'Builder');
  await click(page, 'Send');
  await sleep(700);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.evaluate(() => document.querySelector('main').scrollTo(0, 420));
  await sleep(200);
  await callouts(page, [
    [{ sel: '.toggle', text: 'Response' }, 1],
    ['table', 2],
  ]);
  await shot(page, 't04-builder-response');
  await page.close();
}

// 3b --- exception -----------------------------------------------------------------------------------------
{
  const page = await newPage(1200, 900);
  await demo(page, 'modbus');
  await nav(page, 'Builder');
  await page.click('input[type=checkbox]');
  await field(page, 'Start address', 65535);
  await field(page, 'Quantity', 2);
  await click(page, 'Send');
  await sleep(700);
  await page.evaluate(() => document.querySelector('main').scrollTo(0, 500));
  await sleep(200);
  await shot(page, 't05-builder-exception');
  await page.close();
}

// 4 ---- poller + plot -------------------------------------------------------------------------------------
{
  const page = await newPage(1200, 900);
  await demo(page, 'modbus');
  await nav(page, 'Poller');
  await (await page.$('.editor input[type=file]')).uploadFile(mapFile);
  await sleep(500);
  const value = await page.$eval(
    'select[aria-label="Register map"]',
    (s) => [...s.options].find((o) => o.textContent.startsWith('meter')).value,
  );
  await page.select('select[aria-label="Register map"]', value);
  await field(page, 'Count', 5);
  await field(page, 'Interval (ms)', 200);
  await click(page, 'Start polling');
  await sleep(2500);
  await callouts(page, [
    [{ sel: '.form label', text: 'Count' }, 1],
    [{ sel: '.form label', text: 'Interval' }, 2],
    ['select[aria-label="Register map"]', 3],
    [{ sel: 'button', text: 'Stop' }, 4],
  ]);
  await shot(page, 't06-poller');
  await page.evaluate(() => document.querySelectorAll('.tut-cc').forEach((e) => e.remove()));
  await nav(page, 'Plot');
  await tab(page, '10 s');
  await sleep(1500);
  await callouts(page, [
    ['.uplot', 1],
    [{ sel: '[role=tab]', text: '10 s' }, 2],
    [{ sel: 'button', text: 'Pause' }, 3],
  ]);
  await shot(page, 't07-plot');
  await page.close();
}

// 5 ---- sniffer -------------------------------------------------------------------------------------------
{
  const page = await newPage(1200, 900);
  await demo(page, 'bus');
  await nav(page, 'Sniffer');
  await click(page, 'Start sniffing', '.controls button');
  await sleep(6500);
  await page.evaluate(() =>
    [...document.querySelectorAll('.trow.response')]
      .find((r) => r.textContent.includes('Holding'))
      ?.click(),
  );
  await sleep(300);
  await callouts(page, [
    ['[role=tablist][aria-label=Protocol]', 1],
    [{ sel: 'button', text: 'Stop and save' }, 2],
    ['.thead', 3],
    [{ sel: 'label', text: 'Open a saved capture' }, 4],
  ]);
  await shot(page, 't08-sniffer');
  await page.close();
}

// 6 ---- simulator -----------------------------------------------------------------------------------------
{
  const page = await newPage(1200, 900);
  await demo(page, 'master');
  await nav(page, 'Simulator');
  await click(page, 'Load demo data');
  await click(page, 'Start simulator');
  await sleep(4200);
  await callouts(page, [
    [{ sel: 'button', text: 'Stop' }, 1],
    ['.counters', 2],
    ['[role=tablist][aria-label="Register table"]', 3],
    ['input[aria-label="Address 0"]', 4],
  ]);
  await shot(page, 't09-simulator');
  await page.close();
}

// 7 ---- DNP3 -------------------------------------------------------------------------------------------------
{
  const page = await newPage(1200, 900);
  await demo(page, 'dnp3');
  await nav(page, 'Builder');
  await tab(page, 'DNP3 (serial)');
  await click(page, 'Send');
  await sleep(800);
  await callouts(page, [
    ['[role=tablist][aria-label=Protocol]', 1],
    ['[role=tablist][aria-label=Message]', 2],
    ['.hexview', 3],
  ]);
  await shot(page, 't10-dnp3-builder');
  await page.evaluate(() => document.querySelectorAll('.tut-cc').forEach((e) => e.remove()));
  await nav(page, 'DNP3');
  await click(page, 'Start polling');
  await sleep(4500);
  await callouts(page, [
    [{ sel: 'button', text: 'Stop' }, 1],
    [{ sel: '.toggle', text: 'Points' }, 2],
    ['.cell.changed, .cell', 3],
  ]);
  await shot(page, 't11-dnp3-master');
  await page.close();

  const o = await newPage(1200, 900);
  await demo(o, 'dnp3-master');
  await nav(o, 'DNP3');
  await tab(o, 'Outstation (simulator)');
  await click(o, 'Start outstation');
  await sleep(1200);
  await o.evaluate(() => document.querySelector('.bin')?.click());
  await o.select('select[aria-label="Source of Analog inputs 0"]', 'sine');
  await sleep(3000);
  await callouts(o, [
    [{ sel: 'button', text: 'Stop' }, 1],
    ['[role=tablist][aria-label="Binary events"]', 2],
    ['.bin', 3],
    ['select[aria-label="Source of Analog inputs 0"]', 4],
  ]);
  await shot(o, 't12-dnp3-outstation');
  await o.close();
}

// 8 ---- BACnet and PROFIBUS --------------------------------------------------------------------------------
{
  const page = await newPage(1200, 900);
  await demo(page, 'bacnet');
  await nav(page, 'Builder');
  await tab(page, 'BACnet MS/TP');
  await tab(page, 'ReadProperty');
  await field(page, 'Destination MAC', 5);
  await click(page, 'Send');
  await sleep(800);
  await shot(page, 't13-bacnet');
  await demo(page, 'profibus');
  await tab(page, 'PROFIBUS DP');
  await tab(page, 'Slave diagnosis');
  await click(page, 'Send');
  await sleep(800);
  await shot(page, 't14-profibus');
  await page.close();
}

// 9 ---- DMX -----------------------------------------------------------------------------------------------------
{
  const page = await newPage(1200, 900);
  await nav(page, 'DMX');
  await click(page, 'Use DMX settings');
  await demo(page, 'loopback');
  await page.evaluate(() => {
    for (const [c, v] of [
      [1, 255],
      [2, 180],
      [3, 90],
      [4, 220],
      [5, 40],
    ]) {
      const e = document.querySelector(`input[aria-label="Channel ${c}"]`);
      e.value = v;
      e.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
  await click(page, 'Start sending');
  await sleep(1200);
  await callouts(page, [
    [{ sel: 'button', text: 'Stop' }, 1],
    ['[role=tablist][aria-label="BREAK method"]', 2],
    ['input[aria-label="Channel 1"]', 3],
  ]);
  await shot(page, 't15-dmx-sender');
  await page.close();

  const m = await newPage(1200, 900);
  await nav(m, 'DMX');
  await click(m, 'Use DMX settings');
  await demo(m, 'dmx');
  await click(m, 'Start monitor');
  await sleep(1500);
  await click(m, 'Save as scene');
  await m.select('select[aria-label="Fixture type"]', 'rgb');
  await click(m, 'Add fixture');
  await sleep(5000);
  await m.evaluate(() =>
    document.querySelector('#card-dmx-scenes')?.scrollIntoView({ block: 'start' }),
  );
  await sleep(300);
  await callouts(m, [
    [{ sel: '.toggle', text: 'Scenes' }, 1],
    [{ sel: '.toggle', text: 'Fixtures' }, 2],
    [{ sel: '.toggle', text: 'Receive monitor' }, 3],
  ]);
  await shot(m, 't16-dmx-monitor');
  await m.close();
}

// 10 --- library -----------------------------------------------------------------------------------------------
{
  const page = await newPage(1200, 800);
  await nav(page, 'Builder');
  await page.type('.save-row .name', 'Read meter block');
  await click(page, 'Save to library');
  await sleep(500);
  await nav(page, 'Library');
  await sleep(600);
  await callouts(page, [
    [{ sel: 'button', text: 'Import' }, 1],
    [{ sel: 'button', text: 'Export all' }, 2],
    ['[role=tablist]', 3],
    [{ sel: 'button', text: 'Share' }, 4],
  ]);
  await shot(page, 't17-library');
  await page.close();
}

// 11 --- command palette and collapsing --------------------------------------------------------------------
{
  const page = await newPage(1200, 760);
  await page.keyboard.down('Control');
  await page.keyboard.press('k');
  await page.keyboard.up('Control');
  await sleep(300);
  await page.keyboard.type('dnp3');
  await sleep(300);
  await shot(page, 't18-palette');
  await page.keyboard.press('Escape');
  await nav(page, 'Builder');
  await click(page, 'Library', '.toggle');
  await click(page, 'Response', '.toggle');
  await sleep(200);
  await page.evaluate(() => document.querySelector('main').scrollTo(0, 400));
  await sleep(200);
  await callouts(page, [
    [{ sel: '.toggle', text: 'Request frame' }, 1],
    [{ sel: '.toggle', text: 'Library' }, 2],
  ]);
  await shot(page, 't19-collapse');
  await page.close();
}

// 12 --- network: panel, Modbus TCP, BACnet/IP ------------------------------------------------------------
{
  const page = await newPage(1200, 760);
  await click(page, 'Network');
  await page.click('details.help summary');
  await sleep(300);
  await callouts(page, [
    ['input[aria-label="Bridge address"]', 1],
    ['select[aria-label="The device speaks"]', 2],
    ['pre[aria-label="Command to run"]', 3],
    [{ sel: 'button', text: 'Copy command' }, 4],
    ['form button[type=submit]', 5],
  ]);
  await shot(page, 't20-network-panel');
  await page.close();
}
{
  const page = await newPage(1200, 900);
  await demo(page, 'modbus-tcp');
  await nav(page, 'Builder');
  await tab(page, 'Modbus TCP');
  await click(page, 'Send');
  await sleep(800);
  await callouts(page, [
    ['[role=tablist][aria-label=Protocol]', 1],
    [{ sel: 'label', text: 'Transaction id' }, 2],
    ['.hexview', 3],
    [{ sel: 'button', text: 'Send' }, 4],
  ]);
  await shot(page, 't21-modbus-tcp');
  await page.close();
}
{
  const page = await newPage(1200, 900);
  await demo(page, 'bacnet-ip');
  await nav(page, 'Builder');
  await tab(page, 'BACnet/IP');
  await click(page, 'Find devices');
  await sleep(3500);
  await page.evaluate(() =>
    document.querySelectorAll('table[aria-label="Devices found"] button')[1].click(),
  );
  await click(page, 'Send');
  await sleep(800);
  await callouts(page, [
    [{ sel: 'button', text: 'Find devices' }, 1],
    ['table[aria-label="Devices found"]', 2],
    [{ sel: 'button', text: 'Send' }, 3],
  ]);
  await shot(page, 't22-bacnet-ip');
  await page.close();
}

await browser.close();
console.log('done');
