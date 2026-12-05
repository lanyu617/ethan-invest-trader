// Live diagnostic: creates only a random, unusable session row and deletes it.
// Never changes the singleton portfolio state, login guard, or real sessions.
import nextEnv from '@next/env';
import { randomBytes, createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import dns from 'node:dns';
import { isIP } from 'node:net';
import { market } from '../server/market.mjs';
import { store } from '../server/store.mjs';

nextEnv.loadEnvConfig(process.cwd(), true, { info() {}, error() {} });
// Optional one-run DNS diagnostic. TLS still verifies the configured hostname.
// Obtain a fresh address from a trusted resolver; never persist an IP in app config.
const diagnosticIp = process.argv.find(arg => arg.startsWith('--supabase-ip='))?.split('=')[1];
if (diagnosticIp) {
  assert.equal(isIP(diagnosticIp), 4, 'The diagnostic address must be IPv4.');
  const host = new URL(process.env.SUPABASE_URL).hostname;
  const originalLookup = dns.lookup;
  dns.lookup = function (hostname, options, callback) {
    if (hostname !== host) return originalLookup.call(this, hostname, options, callback);
    const done = typeof options === 'function' ? options : callback;
    process.nextTick(() => typeof options === 'object' && options?.all ? done(null, [{ address: diagnosticIp, family: 4 }]) : done(null, diagnosticIp, 4));
  };
}
const report = { checkedAt: new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }), market: null, database: null };
report.transport = { environmentProxy: process.env.NODE_USE_ENV_PROXY === '1', temporaryDatabaseDns: !!diagnosticIp };
const fault = error => ({ message: error?.message ?? 'Unknown error', code: error?.cause?.code ?? error?.code ?? error?.name });
const fingerprint = state => createHash('sha256').update(JSON.stringify(state)).digest('hex');

async function checkMarket() {
  const started = Date.now();
  try {
    const quote = await market();
    return { ok: true, ms: Date.now() - started, priceUSD: quote.price, quoteAtBeijing: new Date(quote.at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }), historicalPoints: quote.marks.length, splits: quote.splits.length, source: quote.source };
  } catch (error) {
    const upstream = await Promise.all(['query1.finance.yahoo.com', 'query2.finance.yahoo.com'].map(async host => {
      const start = Date.now();
      try {
        const response = await fetch(`https://${host}/v8/finance/chart/TQQQ?range=5d&interval=1d`, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(12000) });
        const data = await response.json();
        return { host, status: response.status, ms: Date.now() - start, validSymbol: data?.chart?.result?.[0]?.meta?.symbol === 'TQQQ' };
      } catch (error) { return { host, ms: Date.now() - start, error: fault(error) }; }
    }));
    return { ok: false, ms: Date.now() - started, error: fault(error), upstream };
  }
}

async function checkDatabase() {
  const url = process.env.SUPABASE_URL; const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return { ok: false, error: 'Missing server database configuration; refusing local fallback.' };
  const tokenHash = randomBytes(32).toString('hex');
  const accountKey = `diagnostic-${randomBytes(16).toString('hex')}`;
  const expires = Date.now() + 5 * 60000;
  const checks = []; let failure = null; let cleanup = false; let before; let writeAttempted = false;
  const rest = async (method, filter = '', data) => {
    const response = await fetch(new URL(`/rest/v1/ethan_sessions${filter}`, url), {
      method, cache: 'no-store', signal: AbortSignal.timeout(15000),
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Prefer: 'return=representation' },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    if (!response.ok) throw new Error(`Supabase ${method}: HTTP ${response.status}`);
    return response.json();
  };
  const filter = `?token_hash=eq.${tokenHash}`;
  try {
    before = await store('state_get'); assert(Number.isSafeInteger(before?.version)); checks.push('portfolio_read');
    writeAttempted = true;
    const inserted = await rest('POST', '', { token_hash: tokenHash, account_key: accountKey, expires_at: expires });
    assert.equal(inserted.length, 1); assert.equal(inserted[0].account_key, accountKey); checks.push('isolated_create');
    const read = await rest('GET', `${filter}&select=account_key,expires_at`);
    assert.equal(read.length, 1); assert.equal(read[0].expires_at, expires); checks.push('isolated_read');
    const updated = await rest('PATCH', filter, { expires_at: expires + 60000 });
    assert.equal(updated.length, 1); assert.equal(updated[0].expires_at, expires + 60000);
    const viaRpc = await store('session_get', { token_hash: tokenHash });
    assert.equal(viaRpc.account_key, accountKey); assert.equal(viaRpc.expires_at, expires + 60000); checks.push('isolated_update_and_rpc_read');
    // Impossible version: exercise write permissions/CAS without overwriting a portfolio.
    assert.equal(await store('state_save', { expected_version: -1, new_state: null }), null); checks.push('portfolio_conflict_guard');
    await store('session_delete', { token_hash: tokenHash });
    assert.deepEqual(await rest('GET', `${filter}&select=token_hash`), []);
    assert.equal(await store('session_get', { token_hash: tokenHash }), null); cleanup = true; checks.push('isolated_delete_verified');
  } catch (error) {
    failure = fault(error);
    if (!before) {
      try {
        const response = await fetch(new URL('/rest/v1/rpc/ethan_state_get', url), { method: 'POST', headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(10000) });
        const data = await response.json();
        failure.connectionProbe = { status: response.status, ...(!response.ok ? { code: data?.code, message: String(data?.message ?? data?.error ?? '').replaceAll(key, '[redacted]').slice(0, 180) } : {}) };
        failure.schemaProbe = await Promise.all(['ethan_state', 'ethan_sessions', 'ethan_login_guard'].map(async table => {
          const result = await fetch(new URL(`/rest/v1/${table}?select=*&limit=0`, url), { headers: { apikey: key, Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10000) });
          const body = await result.json(); return { table, status: result.status, ...(!result.ok ? { code: body?.code } : {}) };
        }));
      } catch (probeError) { failure.connectionProbe = fault(probeError); }
    }
  }
  finally {
    if (!writeAttempted) cleanup = true;
    else if (!cleanup) {
      try { await rest('DELETE', filter); cleanup = (await rest('GET', `${filter}&select=token_hash`)).length === 0; }
      catch { failure = { ...failure, cleanup: 'Cleanup could not be confirmed; the unusable diagnostic row expires shortly.' }; }
    }
  }
  let portfolioUnchanged = null;
  if (before) {
    try { const after = await store('state_get'); portfolioUnchanged = before.version === after.version && fingerprint(before.state) === fingerprint(after.state); }
    catch { checks.push('final_portfolio_read_unavailable'); }
  }
  return { ok: !failure && cleanup, checks, cleanup, portfolioUnchanged, ...(failure ? { error: failure } : {}) };
}

[report.market, report.database] = await Promise.all([checkMarket(), checkDatabase()]);
console.log(JSON.stringify(report, null, 2));
if (!report.market.ok || !report.database.ok) process.exitCode = 1;
