import puppeteer from 'puppeteer-core';
const b = await puppeteer.launch({
  executablePath: '/usr/bin/google-chrome',
  args: ['--no-sandbox'],
  headless: true,
});
const page = await b.newPage();
await page.setViewport({ width: 1200, height: 900 });
await page.goto('http://localhost:4173/rs485-toolkit/', { waitUntil: 'networkidle0' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await page.select('select[aria-label="Demo port type"]', 'modbus');
await page.evaluate(() => document.querySelector('.demo button').click());
await sleep(400);
await page.evaluate(() =>
  [...document.querySelectorAll('nav button')]
    .find((b) => b.textContent.trim().startsWith('Builder'))
    .click(),
);
await sleep(400);
console.log(
  await page.$$eval('label', (l) =>
    l.map((x) => x.textContent.replace(/\s+/g, ' ').trim().slice(0, 30)),
  ),
);
await page.click('input[type=checkbox]');
await sleep(200);
console.log(
  await page.$$eval('label', (l) =>
    l.map((x) => x.textContent.replace(/\s+/g, ' ').trim().slice(0, 30)),
  ),
);
await b.close();
