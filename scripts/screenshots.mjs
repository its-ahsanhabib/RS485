/**
 * Regenerates docs/screenshots/*.png by driving the built app through its demo ports.
 *
 *   npm run build && npm run preview     # in one terminal
 *   npm run screenshots                  # in another  (needs Chrome/Chromium; set CHROME_PATH if not found)
 *
 * Usage: node scripts/screenshots.mjs [url] [outDir]
 */
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const url = process.argv[2] ?? 'http://localhost:4173/rs485-toolkit/';
const out = process.argv[3] ?? 'docs/screenshots';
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rs485-shots-'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({
  executablePath: chrome,
  headless: true,
  args: ['--no-sandbox'],
});

async function newPage(scheme = 'light') {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 820 });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
  await page.goto(url, { waitUntil: 'networkidle0' });
  return page;
}
const nav = (page, label) =>
  page.evaluate(
    (l) =>
      [...document.querySelectorAll('nav button')]
        .find((b) => b.textContent.trim().startsWith(l))
        .click(),
    label,
  );
const clickText = (page, sel, text) =>
  page.evaluate(
    (s, t) => {
      const el = [...document.querySelectorAll(s)].find((e) => e.textContent.trim() === t);
      if (!el) throw new Error(`no ${s} "${t}"`);
      el.click();
    },
    sel,
    text,
  );
const demo = async (page, kind) => {
  await page.select('select[aria-label="Demo port type"]', kind);
  await page.click('.demo button');
  await sleep(250);
};
const field = async (page, label, value) => {
  const handle = await page.evaluateHandle(
    (l) =>
      [...document.querySelectorAll('.form label, .schema-form .field')]
        .map((n) => n.querySelector('input,select'))
        .find(
          (i, k) =>
            i &&
            [...document.querySelectorAll('.form label, .schema-form .field')][k].textContent
              .trim()
              .startsWith(l),
        ),
    label,
  );
  const el = handle.asElement();
  await el.click({ clickCount: 3 });
  await el.type(String(value));
  await page.keyboard.press('Tab');
};
const shot = async (page, name) => {
  await page.screenshot({ path: path.join(out, `${name}.png`) });
  console.log('wrote', name);
};

const mapCsv = [
  'slave,table,reg,name,type,wordOrder,scale,offset,unit,plot,length',
  '1,holding,0,Pressure,u16,,0.1,,kPa,true,',
  '1,holding,1,Flow,u16,,0.1,,kPa,true,',
  '1,holding,2,Counter,u16,,,,n,false,',
  '1,holding,10,Energy,u32,,0.001,,kWh,false,',
  '1,holding,30,Flags,bitfield,,,,,,',
].join('\n');
const mapFile = path.join(tmp, 'meter.csv');
fs.writeFileSync(mapFile, mapCsv);

// ---- Terminal -----------------------------------------------------------------------------------
{
  const page = await newPage();
  await demo(page, 'loopback');
  await nav(page, 'Terminal');
  for (const hex of ['01 03 00 00 00 0A', '11 03 00 6B 00 03']) {
    await page.$eval('input[aria-label="Data to send"]', (e) => {
      e.value = '';
    });
    await page.type('input[aria-label="Data to send"]', hex);
    await page.select('.opts label:nth-child(1) select', 'crc16-modbus');
    await page.keyboard.press('Enter');
    await sleep(250);
  }
  await shot(page, 'terminal');
  await page.close();
}

// ---- Builder ------------------------------------------------------------------------------------
{
  const page = await newPage();
  await demo(page, 'modbus');
  await nav(page, 'Builder');
  await page.type('.save-row .name', 'Read meter block');
  await page.click('.send-row .primary');
  await sleep(600);
  await shot(page, 'builder');
  await page.close();
}

// ---- Poller + Plot (same session) -------------------------------------------------------------------
{
  const page = await newPage();
  await demo(page, 'modbus');
  await nav(page, 'Poller');
  await (await page.$('.editor input[type=file]')).uploadFile(mapFile);
  await sleep(500);
  await field(page, 'Count', 500);
  await field(page, 'Interval (ms)', 100);
  await page.click('.runbar .primary');
  await sleep(5500);
  await shot(page, 'poller');
  await nav(page, 'Plot');
  await clickText(page, '[role=tab]', '10 s'); // a 10 s window fills the chart
  await sleep(800);
  await shot(page, 'plot');
  await page.close();

  // the same plot in the dark theme
  const dark = await newPage('dark');
  await demo(dark, 'modbus');
  await nav(dark, 'Poller');
  await (await dark.$('.editor input[type=file]')).uploadFile(mapFile);
  await sleep(500);
  await field(dark, 'Count', 20);
  await field(dark, 'Interval (ms)', 100);
  await dark.click('.runbar .primary');
  await sleep(5500);
  await nav(dark, 'Plot');
  await clickText(dark, '[role=tab]', '10 s');
  await sleep(800);
  await shot(dark, 'plot-dark');
  await dark.close();
}

// ---- Sniffer ------------------------------------------------------------------------------------
{
  const page = await newPage();
  await demo(page, 'bus');
  await nav(page, 'Sniffer');
  await clickText(page, '.controls button', 'Start sniffing');
  await sleep(6500);
  await page.evaluate(() =>
    [...document.querySelectorAll('.trow.response')]
      .find((r) => r.textContent.includes('Holding'))
      ?.click(),
  );
  await sleep(300);
  await shot(page, 'sniffer');
  await page.close();
}

// ---- Simulator ----------------------------------------------------------------------------------
{
  const page = await newPage();
  await demo(page, 'master');
  await nav(page, 'Simulator');
  await clickText(page, 'button', 'Load demo data');
  await clickText(page, '.controls button', 'Start simulator');
  await sleep(4200);
  await shot(page, 'simulator');
  await page.close();
}

// ---- Library ------------------------------------------------------------------------------------
{
  const page = await newPage();
  const now = '2026-12-15T13:50:00.000Z';
  const pkt = (id, name, hex, fields, tags, folder, notes = '') => ({
    id,
    name,
    protocol: 'modbus-rtu',
    fields,
    hex,
    tags,
    ...(folder ? { folder } : {}),
    notes,
    createdAt: now,
    updatedAt: now,
  });
  const doc = {
    schema: 'rs485kit/2',
    packets: [
      pkt(
        'a1',
        'Read meter block',
        '01 03 00 00 00 0A C5 CD',
        { slave: 1, fc: 3, start: 0, count: 10 },
        ['meter', 'read'],
        'Site A',
        'Energy meter, holding registers 40001-40010',
      ),
      pkt(
        'a2',
        'Read input registers',
        '01 04 00 00 00 02 71 CB',
        { slave: 1, fc: 4, start: 0, count: 2 },
        ['meter'],
        'Site A',
      ),
      pkt(
        'a3',
        'Set pump speed',
        '02 06 00 0A 03 E8 A9 A6',
        { slave: 2, fc: 6, start: 10, value: 1000 },
        ['pump', 'write'],
        'Site B',
        'Speed in 0.1 %',
      ),
      pkt(
        'a4',
        'Relay on',
        '03 05 00 00 FF 00 8D DB',
        { slave: 3, fc: 5, start: 0, coil: true },
        ['relay', 'write'],
        'Site B',
      ),
    ],
    registerMaps: [
      {
        id: 'm1',
        name: 'Energy meter X',
        entries: [
          {
            slave: 1,
            table: 'holding',
            reg: 0,
            name: 'V_L1',
            type: 'f32',
            wordOrder: 'ABCD',
            unit: 'V',
            plot: true,
          },
        ],
      },
    ],
  };
  const f = path.join(tmp, 'library.json');
  fs.writeFileSync(f, JSON.stringify(doc));
  await nav(page, 'Library');
  await sleep(300);
  await (await page.$('input[type=file]')).uploadFile(f);
  await sleep(400);
  await page.evaluate(() =>
    [...document.querySelectorAll('dialog[open] .actions button')]
      .find((b) => b.textContent.trim() === 'Merge')
      ?.click(),
  );
  await sleep(700);
  await shot(page, 'library');
  await page.close();
}

// ---- DMX ----------------------------------------------------------------------------------------
{
  const page = await newPage();
  await nav(page, 'DMX');
  await sleep(200);
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('.warn button')][0];
    b?.click();
  });
  await sleep(200);
  await demo(page, 'loopback');
  await page.evaluate(() => {
    const set = (ch, v) => {
      const e = document.querySelector(`input[aria-label="Channel ${ch}"]`);
      e.value = v;
      e.dispatchEvent(new Event('input', { bubbles: true }));
    };
    [
      [1, 255],
      [2, 200],
      [3, 140],
      [4, 80],
      [5, 30],
      [8, 255],
      [12, 180],
      [16, 90],
      [20, 255],
      [24, 120],
      [30, 60],
    ].forEach(([c, v]) => set(c, v));
  });
  await clickText(page, '.controls button', 'Start sending');
  await sleep(1200);
  await shot(page, 'dmx');
  await page.close();
}

// ---- Other protocols in the Builder: DNP3, BACnet MS/TP, PROFIBUS DP ---------------------------------
const builderShot = async (name, demoKind, protocolText, setup) => {
  const page = await newPage();
  await demo(page, demoKind);
  await nav(page, 'Builder');
  await sleep(300);
  // the protocol is a tab above the form
  await clickText(page, '[role=tab]', protocolText);
  await sleep(300);
  await setup(page);
  await page.click('.send-row .primary');
  await sleep(700);
  await shot(page, name);
  await page.close();
};
// options of a field are tabs (chips) inside the field
const choose = (page, label, optionText) =>
  page.evaluate(
    (l, t) => {
      const field = [...document.querySelectorAll('.form label, .schema-form .field')].find((n) =>
        n.textContent.trim().startsWith(l),
      );
      const tab = [...field.querySelectorAll('[role=tab]')].find((b) => b.textContent.includes(t));
      if (!tab) throw new Error(`no option "${t}" in "${l}"`);
      tab.click();
    },
    label,
    optionText,
  );
await builderShot('dnp3', 'dnp3', 'DNP3 (serial)', async () => {});
await builderShot('bacnet', 'bacnet', 'BACnet MS/TP', async (page) => {
  await choose(page, 'Message', 'ReadProperty');
  await sleep(200);
  await field(page, 'Destination MAC', 5);
  await field(page, 'Property', 77); // a long list: type the property id (77 = object-name)
});
await builderShot('profibus', 'profibus', 'PROFIBUS DP', async (page) => {
  await choose(page, 'Message', 'Slave diagnosis');
});

// ---- DMX monitor with scenes and fixtures -----------------------------------------------------------
{
  const page = await newPage();
  await nav(page, 'DMX');
  await sleep(200);
  await page.evaluate(() => [...document.querySelectorAll('.warn button')][0]?.click());
  await sleep(200);
  await demo(page, 'dmx');
  await clickText(page, 'button', 'Start monitor');
  await sleep(1500);
  await clickText(page, 'button', 'Save as scene');
  await page.select('select[aria-label="Fixture type"]', 'rgb');
  await clickText(page, 'button', 'Add fixture');
  await page.select('select[aria-label="Fixture type"]', 'moving-head');
  await clickText(page, 'button', 'Add fixture');
  await sleep(300);
  await sleep(5000); // let the toast go
  await page.evaluate(() =>
    document.querySelector('#card-dmx-monitor')?.scrollIntoView({ block: 'center' }),
  );
  await sleep(300);
  await shot(page, 'dmx-monitor');
  await page.close();
}

// ---- DNP3 master and outstation -----------------------------------------------------------------------
{
  const page = await newPage();
  await demo(page, 'dnp3');
  await nav(page, 'DNP3');
  await sleep(300);
  await clickText(page, 'button', 'Start polling');
  await sleep(5000);
  await shot(page, 'dnp3-master');
  await page.close();

  const out = await newPage();
  await demo(out, 'dnp3-master');
  await nav(out, 'DNP3');
  await sleep(300);
  await clickText(out, '[role=tab]', 'Outstation (simulator)');
  await clickText(out, 'button', 'Start outstation');
  await sleep(1200);
  await out.evaluate(() => document.querySelector('.bin')?.click());
  await out.select('select[aria-label="Source of Analog inputs 0"]', 'sine');
  await out.select('select[aria-label="Source of Analog inputs 1"]', 'ramp');
  await sleep(3500);
  await shot(out, 'dnp3-outstation');
  await out.close();
}

await browser.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log('done');
