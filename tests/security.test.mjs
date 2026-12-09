// Automatic security tests for Rider Ledger.
// Runs the app in a real browser (Playwright) and tries to attack it.
// Usage:  npm test            (uses Playwright's Chromium)
//         PW_CHANNEL=msedge npm test   (uses installed Microsoft Edge instead)
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = fileURLToPath(new URL('../docs/', import.meta.url));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };

// ---- tiny static server for docs/ ----
const server = createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^([/\\])+/, '');
  const file = join(ROOT, path === '' || path.endsWith('/') || path.endsWith('\\') ? join(path, 'index.html') : path);
  if (!file.startsWith(ROOT)) { res.writeHead(403).end(); return; }
  let body;
  try { body = await readFile(file); } catch { res.writeHead(404).end('not found'); return; }
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' }).end(body);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const APP = `http://127.0.0.1:${server.address().port}/`;

// ---- tiny test runner ----
let failed = 0;
async function test(name, fn) {
  try { await fn(); console.log(`  PASS  ${name}`); }
  catch (e) { failed++; console.log(`  FAIL  ${name}\n        ${e.message}`); }
}
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };

const XSS = [
  '<img src=x onerror="window.__hacked=1">',
  '"><svg onload="window.__hacked=1">',
  '<script>window.__hacked=1</script>',
  'javascript:window.__hacked=1',
  "'; DROP TABLE entries; --",
  "1' OR '1'='1",
];

const browser = await chromium.launch(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {});

async function freshPage() {
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  const page = await ctx.newPage();
  page.on('dialog', d => d.accept());           // auto-confirm "Restore?" / "Delete?"
  await page.goto(APP);
  await page.waitForSelector('#dayStats .stat');
  return page;
}
const stored = page => page.evaluate(() => JSON.parse(localStorage.getItem('riderLedger.v1') || '{"entries":[]}'));
async function addEntry(page, type, amount, note = '', orders = '') {
  await page.click(`#typePills [data-t="${type}"]`);
  await page.fill('#amount', String(amount));
  if (type === 'income') await page.fill('#orders', String(orders));
  await page.fill('#note', note);
  await page.click('#addBtn');
}
async function restoreFile(page, text) {
  await page.setInputFiles('#importFile', { name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  await page.waitForTimeout(300);
}
async function capture(page, buttonSelector) {
  return page.evaluate(async sel => {
    let text = ''; const orig = URL.createObjectURL;
    URL.createObjectURL = b => { b.text().then(t => (text = t)); return 'blob:test'; };
    document.querySelector(sel).click();
    await new Promise(r => setTimeout(r, 200));
    URL.createObjectURL = orig; return text;
  }, buttonSelector);
}

console.log('Rider Ledger security tests\n');

await test('Totals are calculated correctly', async () => {
  const page = await freshPage();
  await addEntry(page, 'income', 120, '', 10);
  await addEntry(page, 'fuel', 18);
  await addEntry(page, 'food', 12.5);
  const text = await page.innerText('#dayStats');
  assert(text.includes('120.00') && text.includes('30.50') && text.includes('89.50'), `unexpected totals: ${text}`);
  await page.context().close();
});

await test('XSS / SQL-style text typed into Note is shown as plain text, never run', async () => {
  const page = await freshPage();
  for (const p of XSS) await addEntry(page, 'food', 1, p);
  await page.click('nav.tabs [data-v="v-month"]'); await page.click('nav.tabs [data-v="v-day"]');
  assert(!(await page.evaluate(() => window.__hacked)), 'injected code ran');
  const notes = (await stored(page)).entries.map(e => e.note);
  assert(XSS.every((p, i) => notes[i] === p), 'notes were not stored exactly as typed');
  const shown = await page.$$eval('#dayList .n', els => els.map(e => e.textContent));
  assert(XSS.every(p => shown.includes(p)), 'notes were not displayed as plain text');
  await page.context().close();
});

await test('XSS in the currency setting is cleaned', async () => {
  const page = await freshPage();
  // Set the value directly (bypassing the 5-character limit) to test the app's own cleaning.
  await page.evaluate(() => { const c = document.querySelector('#currency'); c.value = '<img src=x onerror="window.__hacked=1">'; c.dispatchEvent(new Event('change')); });
  await addEntry(page, 'income', 5);
  await page.click('nav.tabs [data-v="v-month"]'); await page.click('nav.tabs [data-v="v-day"]');
  assert(!(await page.evaluate(() => window.__hacked)), 'injected code ran');
  assert(!/[<>"]/.test((await stored(page)).currency), 'currency kept HTML characters');
  await page.context().close();
});

await test('Malicious backup file cannot run code, pollute objects or break the app', async () => {
  const page = await freshPage();
  await restoreFile(page, JSON.stringify({
    currency: '<svg onload="window.__hacked=1">',
    entries: [
      { id: '"><img src=x onerror="window.__hacked=1">', date: '2026-01-01', type: 'income', amount: 5, orders: '<img src=x onerror="window.__hacked=1">' },
      { type: '__proto__', amount: 1, date: '2026-01-01' },
      { type: 'bogus', amount: 1, date: '2026-01-01' },
      { type: 'fuel', amount: -50, date: '2026-01-01' },
      { type: 'fuel', amount: 'abc', date: '2026-01-01' },
      { type: 'fuel', amount: 1e12, date: '2026-01-01' },
      { type: 'fuel', amount: 3, date: '<script>' },
    ],
    __proto__: { polluted: 1 },
  }));
  await page.fill('#day', '2026-01-01'); await page.dispatchEvent('#day', 'change');
  await page.click('nav.tabs [data-v="v-month"]'); await page.click('nav.tabs [data-v="v-day"]');
  assert(!(await page.evaluate(() => window.__hacked)), 'injected code ran');
  assert(!(await page.evaluate(() => ({}).polluted)), 'prototype was polluted');
  const db = await stored(page);
  assert(db.entries.length === 1, `expected only 1 valid entry kept, got ${db.entries.length}`);
  assert(await page.isVisible('#dayStats .stat'), 'app stopped rendering');
  await page.context().close();
});

await test('Invalid files are rejected and existing data is kept', async () => {
  const page = await freshPage();
  await addEntry(page, 'income', 50);
  await restoreFile(page, 'this is not json');
  await restoreFile(page, JSON.stringify({ hello: 'world' }));
  assert((await stored(page)).entries.length === 1, 'data was replaced by an invalid file');
  await page.context().close();
});

await test('Backup -> delete all -> restore brings every entry back', async () => {
  const page = await freshPage();
  await addEntry(page, 'income', 100, 'lunch', 8);
  await addEntry(page, 'fuel', 20, 'RON95');
  await addEntry(page, 'food', 9.9, 'teh tarik');
  const backup = await capture(page, '#exportJson');
  await page.click('nav.tabs [data-v="v-settings"]');
  await page.click('#wipe');
  assert((await stored(page)).entries.length === 0, 'delete all did not delete');
  await restoreFile(page, backup);
  const after = (await stored(page)).entries;
  assert(after.length === 3 && after.map(e => e.amount).join() === '100,20,9.9', `restore mismatch: ${JSON.stringify(after)}`);
  await page.context().close();
});

await test('Backup reminder appears after 7 days and clears after backing up', async () => {
  const page = await freshPage();
  await page.evaluate(() => localStorage.setItem('riderLedger.v1', JSON.stringify({
    currency: 'RM', lastBackup: Date.now() - 9 * 864e5,
    entries: [{ id: 'a1', date: '2026-01-01', type: 'income', amount: 10, created: Date.now() - 9 * 864e5 }],
  })));
  await page.reload(); await page.waitForSelector('#dayStats .stat');
  assert(await page.isVisible('#backupNag'), 'reminder not shown after 9 days');
  await capture(page, '#backupNagBtn');
  assert(!(await page.isVisible('#backupNag')), 'reminder still shown after backing up');
  assert((await page.innerText('#backupStatus')).includes('today'), 'backup status not updated');
  await page.context().close();
});

await test('CSV export neutralises spreadsheet formulas', async () => {
  const page = await freshPage();
  await addEntry(page, 'food', 1, '=HYPERLINK("http://evil","x")');
  await addEntry(page, 'food', 1, '+1+1');
  const csv = await capture(page, '#exportCsv');
  assert(csv.includes(`"'=HYPERLINK`) && csv.includes(`"'+1+1"`), `formula not neutralised:\n${csv}`);
  await page.context().close();
});

await test('Content-Security-Policy blocks injected inline scripts', async () => {
  const page = await freshPage();
  const csp = await page.getAttribute('meta[http-equiv="Content-Security-Policy"]', 'content');
  assert(csp && /script-src 'self'(;|$)/.test(csp) && !/script-src[^;]*unsafe-inline/.test(csp), `weak CSP: ${csp}`);
  await page.evaluate(() => { const d = document.createElement('div'); d.innerHTML = '<img src=x onerror="window.__hacked=1">'; document.body.append(d); });
  await page.waitForTimeout(300);
  assert(!(await page.evaluate(() => window.__hacked)), 'inline handler ran despite CSP');
  await page.context().close();
});

await test('App refuses to show inside another site\'s frame (clickjacking)', async () => {
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  const page = await ctx.newPage();
  for (const attrs of ['', 'sandbox="allow-scripts allow-same-origin"']) {
    await page.setContent(`<iframe ${attrs} src="${APP}" width="400" height="600"></iframe>`);
    await page.waitForTimeout(1200);
    const frame = page.frames().find(f => f.url().startsWith(APP));
    assert(frame, 'frame did not load');
    const controls = await frame.$$('button, input, #dayStats');
    assert(controls.length === 0, `app controls were available inside a frame (${controls.length} found)`);
    assert((await frame.innerText('body')).includes('Open Rider Ledger'), 'no "open directly" link shown');
  }
  // With scripts blocked entirely, the page must stay fully hidden.
  await page.setContent(`<iframe sandbox="" src="${APP}" width="400" height="600"></iframe>`);
  await page.waitForTimeout(1200);
  const frame = page.frames().find(f => f.url().startsWith(APP));
  assert(await frame.evaluate(() => getComputedStyle(document.documentElement).display) === 'none' ||
         (await frame.$$('button')).length === 0, 'app visible in a script-less frame');
  await ctx.close();
});

await test('No calls to outside websites', async () => {
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const outside = [];
  page.on('request', r => { if (!r.url().startsWith(APP) && !r.url().startsWith('data:')) outside.push(r.url()); });
  await page.goto(APP); await page.waitForSelector('#dayStats .stat');
  await addEntry(page, 'income', 10);
  await page.click('nav.tabs [data-v="v-month"]'); await page.click('nav.tabs [data-v="v-settings"]');
  assert(outside.length === 0, `contacted: ${outside.join(', ')}`);
  await ctx.close();
});

await test('App version and offline-cache version match', async () => {
  const app = await readFile(join(ROOT, 'app.js'), 'utf8');
  const sw = await readFile(join(ROOT, 'sw.js'), 'utf8');
  const html = await readFile(join(ROOT, 'index.html'), 'utf8');
  const a = app.match(/APP_VERSION = \{ number: (\d+)/)?.[1];
  const s = sw.match(/rider-ledger-v(\d+)/)?.[1];
  const sf = sw.match(/app\.js\?v=(\d+)/)?.[1];
  const h = html.match(/src="app\.js\?v=(\d+)"/)?.[1];
  // All four must match, or a phone can get a new page with an old cached script (blank screen).
  assert(a && a === s && a === sf && a === h,
    `versions differ: app.js=${a}, sw.js cache=v${s}, sw.js file list=app.js?v=${sf}, index.html=app.js?v=${h} - bump all four`);
});

await browser.close();
server.close();
console.log(failed ? `\n${failed} test(s) FAILED` : '\nAll tests passed');
process.exit(failed ? 1 : 0);
