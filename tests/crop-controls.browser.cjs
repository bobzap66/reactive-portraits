// Optional browser regression: node tests/crop-controls.browser.cjs
// Requires Playwright and Chromium (CHROMIUM_PATH may override its executable).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { chromium } = require('playwright');
const root = path.join(__dirname, '..');
const config = require('../campaigns.example.json');
const campaign = config.campaigns[0].id;
let state = { campaign, sessions: { [campaign]: { active: null, activeSpeakers: [], absent: {}, crops: {} } } };
let writes = 0;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const server = http.createServer(async (req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  if (pathname === '/api/state' && req.method === 'POST') {
    let body = '';
    for await (const chunk of req) body += chunk;
    await sleep(800); // slower than a state poll
    const next = JSON.parse(body);
    next.sessions[campaign].active = state.sessions[campaign].active;
    next.sessions[campaign].activeSpeakers = state.sessions[campaign].activeSpeakers;
    state = next; writes++;
    res.writeHead(204).end();
  } else if (pathname === '/api/state' || pathname === '/api/config') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(pathname.endsWith('state') ? state : config));
  } else {
    const name = pathname === '/' ? 'index.html' : pathname.slice(1);
    const file = path.join(root, name);
    const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
    if (!fs.existsSync(file)) return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  }
});
(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--no-sandbox'] });
    const page = await browser.newPage({ viewport: { width: 1280, height: 850 } });
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    const url = 'http://127.0.0.1:' + server.address().port;
    await page.goto(url);
    const zoom = page.getByRole('spinbutton', { name: 'Zoom crop for Game Master (exact value)' });
    const slider = page.getByRole('slider', { name: 'Zoom crop for Game Master', exact: true });
    await zoom.waitFor();
    const original = await slider.elementHandle();
    const rect = await slider.boundingBox();
    state.sessions[campaign].activeSpeakers = ['gm'];
    await page.waitForFunction(() => document.querySelector('[data-person-id=gm]').classList.contains('speaking'));
    assert.equal(await original.evaluate(el => el.isConnected), true);
    assert.deepEqual(await slider.boundingBox(), rect);
    await slider.focus();
    await slider.press('ArrowRight');
    assert.equal(await zoom.inputValue(), '1.26');
    await page.getByRole('button', { name: 'Increase Zoom crop for Game Master' }).click();
    assert.equal(await zoom.inputValue(), '1.27');
    await zoom.fill('2.34');
    state.sessions[campaign].activeSpeakers = ['hero-one'];
    await sleep(1300);
    assert.equal(await zoom.inputValue(), '2.34');
    await zoom.press('Enter');
    await sleep(2200);
    assert.equal(state.sessions[campaign].crops.gm.zoom, 2.34);
    assert.equal(await slider.inputValue(), '2.34');
    assert.equal(await original.evaluate(el => el.isConnected), true);
    const vertical = page.getByRole('spinbutton', { name: 'Vertical crop for Game Master (exact value)' });
    await vertical.fill('-21.7');
    await vertical.press('Enter');
    await sleep(1200);
    assert.equal(state.sessions[campaign].crops.gm.y, -21.7);
    await vertical.fill('-99');
    await vertical.press('Enter');
    assert.equal(await vertical.inputValue(), '-50.0');
    await vertical.fill('24');
    await vertical.press('Escape');
    assert.equal(await vertical.inputValue(), '-50.0');
    await sleep(1300);
    assert.equal(state.sessions[campaign].crops.gm.y, -50);
    await page.reload();
    assert.equal(await zoom.inputValue(), '2.34');
    assert.equal(await vertical.inputValue(), '-50.0');
    const overlay = await browser.newPage();
    await overlay.goto(url + '/?overlay&campaign=' + campaign);
    await overlay.locator('[data-person-id=gm]').waitFor();
    assert.equal(await overlay.locator('.crop-control').count(), 0);
    assert.equal(await overlay.locator('[data-person-id=gm] img:not(.portrait-backdrop)').evaluate(el => el.style.getPropertyValue('--zoom')), '2.34');
    assert.deepEqual(errors, []);
    assert.ok(writes > 0);
    console.log('Crop browser regression passed.');
  } finally {
    await browser?.close();
    server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
