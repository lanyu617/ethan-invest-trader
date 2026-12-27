// Run after npm run build. Dummy credentials only; no database calls or writes.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import { hashPassword } from '../server/auth.mjs';

const base = 'http://localhost:4175';
const secret = randomBytes(48).toString('hex');
const hash = await hashPassword(randomBytes(24).toString('hex'));
const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', '4175'], {
  env: { ...process.env, NODE_ENV: 'production', LOCAL_DEV: '', VERCEL: '', APP_USERNAME: 'production-test-owner', APP_PASSWORD_HASH: hash.replaceAll('$', '\\$'), APP_SESSION_SECRET: secret, APP_SESSION_DAYS: '30', APP_ORIGIN: 'https://localhost:4175', SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '', NEXT_TELEMETRY_DISABLED: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let output = ''; server.stdout.on('data', data => { output += data; }); server.stderr.on('data', data => { output += data; });
let browser;
try {
  const deadline = Date.now() + 30000;
  while (true) {
    if (server.exitCode !== null) throw Error(output);
    let response; try { response = await fetch(base + '/api/state', { signal: AbortSignal.timeout(1500) }); } catch {}
    if (response?.status === 401) break;
    if (response?.status === 503) throw Error('Production test configuration invalid: ' + await response.text());
    if (Date.now() > deadline) throw Error('Production server timeout: ' + output);
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  const first = await fetch(base); const second = await fetch(base);
  const backup=await fetch(base+'/api/device-backup',{method:'POST',headers:{origin:'https://localhost:4175','content-type':'application/json'},body:'{"action":"info"}'});
  assert.equal(backup.status,401);
  assert.match(backup.headers.get('cache-control'),/no-store/);
  assert.equal((await fetch(base+'/api/alert-history')).status,401);
  for(const path of ['/api/portfolio/intraday','/api/trader-health','/api/performance','/api/performance?day=2026-12-11','/api/performance?series=derivatives&day=2026-12-11']) {
    const response=await fetch(base+path);
    assert.equal(response.status,401);
    assert.match(response.headers.get('cache-control'),/no-store/);
  }
  assert.match(first.headers.get('cache-control'), /no-store/);
  const csp = first.headers.get('content-security-policy');
  assert.match(csp, /'nonce-[^']+'/); assert(!csp.includes('unsafe-eval'));
  assert.notEqual(csp, second.headers.get('content-security-policy'));
  const html = await first.text(); assert(!html.includes(secret)); assert(!html.includes(hash)); assert(!html.includes('production-test-owner'));
  browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const page = await context.newPage(); const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => { window.__violations = []; document.addEventListener('securitypolicyviolation', event => window.__violations.push(event.violatedDirective)); });
  await page.goto(base); await page.waitForSelector('#login-form');
  const icons = await page.locator('link[rel="icon"],link[rel="apple-touch-icon"]').evaluateAll(links=>links.map(link=>link.href));
  assert(icons.some(url=>new URL(url).pathname==='/favicon.ico'));
  const manifestURL = await page.locator('link[rel="manifest"]').evaluate(link=>link.href);
  const manifest = await (await fetch(manifestURL)).json();
  for (const {src} of manifest.icons) icons.push(new URL(src,manifestURL).href);
  for (const url of new Set(icons)) {
    assert.equal(new URL(url).origin,base);
    const response = await fetch(url);
    assert.equal(response.status,200,url);
    assert.match(response.headers.get('content-type'),/^image\//,url);
  }
  assert.equal(await page.locator('.bottom-nav').count(), 0);
  await page.locator('[name=username]').fill('interactive input');
  assert.equal(await page.locator('[name=username]').inputValue(), 'interactive input');
  assert.deepEqual(await page.evaluate(() => window.__violations), []);
  assert.deepEqual(errors, []);
  assert.match((await fetch(base + '/api/auth')).headers.get('cache-control'), /no-store/);
  console.log('PASS: production hydration, per-request CSP nonce, protected API, no private SSR data.');
} finally { await browser?.close(); server.kill(); }
