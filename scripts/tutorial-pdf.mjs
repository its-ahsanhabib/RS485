/**
 * Makes docs/RS485-Toolkit-Tutorial.pdf from docs/TUTORIAL.md: Markdown → HTML (marked) → PDF (Chrome).
 *
 *   npm run tutorial:pdf          (needs Chrome; set CHROME_PATH if it is not found)
 *
 * The quiz answers (<details>) are expanded in the PDF, since paper cannot be clicked.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { marked } from 'marked';
import puppeteer from 'puppeteer-core';

const src = 'docs/TUTORIAL.md';
const out = process.argv[2] ?? 'docs/RS485-Toolkit-Tutorial.pdf';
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

let md = fs.readFileSync(src, 'utf8');
// repository links that make no sense on paper
md = md.replace(
  /\]\((?:\.\.\/)?(README|ROADMAP|DECISIONS|JSON_FORMAT|PROTOCOL_PLUGINS)\.md\)/g,
  '](#appendix-d-where-next)',
);

const slug = (t) =>
  t
    .toLowerCase()
    .replace(/<[^>]+>/g, '')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-');
const renderer = new marked.Renderer();
renderer.heading = ({ tokens, depth }) => {
  const text = tokens.map((t) => t.raw ?? t.text ?? '').join('');
  return `<h${depth} id="${slug(text)}">${marked.parseInline(text)}</h${depth}>\n`;
};
let html = marked.parse(md, { renderer, gfm: true });
html = html
  .replace(/<details>/g, '<details open>')
  .replace(/<li><input /g, '<li class="task"><input ');

const css = `
  @page { size: A4; margin: 18mm 16mm 20mm; }
  * { box-sizing: border-box; }
  body { font: 10.5pt/1.5 -apple-system, "Segoe UI", Roboto, "Noto Sans", Helvetica, Arial, sans-serif; color: #1b2230; }
  h1 { font-size: 24pt; margin: 0 0 6pt; border-bottom: 3px solid #0b7fc7; padding-bottom: 6pt; }
  h2 { font-size: 17pt; margin: 22pt 0 8pt; padding-top: 6pt; border-top: 1px solid #d5dbe5; break-after: avoid; }
  h3 { font-size: 13pt; margin: 16pt 0 6pt; break-after: avoid; }
  h2:first-of-type { break-before: avoid; }
  p, li { orphans: 3; widows: 3; }
  img { max-width: 100%; border: 1px solid #d5dbe5; border-radius: 4px; margin: 6pt 0; break-inside: avoid; }
  table { border-collapse: collapse; width: 100%; margin: 8pt 0; font-size: 9.5pt; break-inside: avoid; }
  th, td { border: 1px solid #d5dbe5; padding: 4pt 6pt; text-align: left; vertical-align: top; }
  th { background: #f1f4f9; }
  code { font-family: "SF Mono", Consolas, "Liberation Mono", monospace; font-size: 9pt; background: #f1f4f9; padding: 0 3pt; border-radius: 3px; }
  pre { background: #f1f4f9; border-radius: 4px; padding: 8pt; overflow: hidden; break-inside: avoid; }
  pre code { background: none; padding: 0; }
  blockquote { margin: 8pt 0; padding: 6pt 12pt; background: #eef6fd; border-left: 4px solid #0b7fc7; break-inside: avoid; }
  blockquote p { margin: 3pt 0; }
  details { margin: 6pt 0; padding: 6pt 10pt; background: #f6f8fb; border: 1px solid #d5dbe5; border-radius: 4px; break-inside: avoid; }
  summary { font-weight: 600; cursor: default; }
  hr { border: 0; border-top: 1px solid #d5dbe5; margin: 14pt 0; }
  a { color: #0b6bb0; text-decoration: none; }
  li.task { list-style: none; margin-left: -14pt; }
  ul.contains-task-list { list-style: none; }
`;
const doc = `<!doctype html><html><head><meta charset="utf-8"><title>RS485 Toolkit tutorial</title><style>${css}</style></head><body>${html}</body></html>`;
const tmp = path.resolve('docs', '.tutorial-print.html');
fs.writeFileSync(tmp, doc);

const browser = await puppeteer.launch({
  executablePath: chrome,
  headless: true,
  args: ['--no-sandbox'],
});
try {
  const page = await browser.newPage();
  await page.goto(pathToFileURL(tmp).href, { waitUntil: 'networkidle0' });
  await page.pdf({
    path: out,
    format: 'A4',
    printBackground: true,
    displayHeaderFooter: true,
    headerTemplate: '<span></span>',
    footerTemplate:
      '<div style="font:8px sans-serif;color:#667;width:100%;text-align:center">RS485 Toolkit tutorial · page <span class="pageNumber"></span> of <span class="totalPages"></span></div>',
    margin: { top: '18mm', bottom: '20mm', left: '16mm', right: '16mm' },
  });
} finally {
  await browser.close();
  fs.rmSync(tmp, { force: true });
}
console.log('wrote', out, `(${(fs.statSync(out).size / 1024 / 1024).toFixed(1)} MB)`);
