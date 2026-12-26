import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { publishResearch, latestResearch } from '../src/server/research-api.ts';
import { researchFixture } from './fixtures/research-snapshot.mjs';

// Isolated handlers. No credentials, deployed routes, database or network calls.
const origin = 'https://ethaninvesttrader.vercel.app';
const target = origin + '/api/internal/research/v1/snapshots';
const now = Date.parse('2026-12-11T22:00:00Z');
const clock = () => now;
const identity = () => ({ origin, accountKey: 'c'.repeat(64) });
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const publisher = { production: true, publicKey: publicKey.export({ format: 'pem', type: 'spki' }), now: clock, identity };
const reader = { disabled: false, authenticated: async () => true, now: clock, identity };
const probe = '{"kind":"probe","schemaVersion":1}';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
function post(body = probe, opts = {}) {
  const timestamp = String(now / 1000 + (opts.skew ?? 0));
  const nonce = opts.nonce ?? randomBytes(16).toString('hex');
  const text = ['invest-research-v1', 'POST', target, timestamp, nonce, digest(body)].join('\n');
  const signature = sign(null, Buffer.from(text), privateKey).toString('base64url');
  return new Request(opts.url ?? target, { method: 'POST', body: opts.body ?? body, headers: {
    'content-type': 'application/json', 'x-research-timestamp': timestamp, 'x-research-nonce': nonce,
    'x-research-signature': signature, ...opts.headers,
  } });
}
const get = (query = 'window=21', headers = { 'sec-fetch-site': 'same-origin' }) =>
  new Request(origin + '/api/research/v1/latest?' + query, { headers });
async function check(response, status) {
  assert.equal(response.status, status);
  assert.match(response.headers.get('cache-control'), /private/);
  assert.match(response.headers.get('cache-control'), /no-store/);
  assert.equal(response.headers.get('vercel-cdn-cache-control'), 'no-store');
  assert.equal(response.headers.has('access-control-allow-origin'), false);
  return response.json();
}

test('signed probe consumes only a nonce and shares replay protection with publication', async () => {
  const calls = [];
  const rpc = async (action, params) => {
    calls.push({ action, params });
    return { status: calls.length === 1 ? 'ok' : 'replay' };
  };
  const nonce = 'f'.repeat(32);
  const deps = { ...publisher, rpc };
  assert.deepEqual(await check(await publishResearch(post(probe, { nonce, skew: -180 }), deps), 200), { status: 'ok' });
  assert.deepEqual(calls[0], { action: 'research_probe_v1', params: { p_nonce: nonce, p_sent_at: now / 1000 - 180 } });
  await check(await publishResearch(post(JSON.stringify(researchFixture()), { nonce }), deps), 409);
  assert.equal(calls[1].action, 'research_publish_v1');
  assert.equal(calls[1].params.p_nonce, nonce);
});

test('signed owner-bound request preserves raw hash and publication outcome', async () => {
  const snapshot = researchFixture();
  const bytes = JSON.stringify(snapshot, null, 1) + '\n';
  const hash = digest(bytes);
  for (const [status, code] of [['published', 200], ['duplicate', 200], ['historical', 200],
    ['conflict', 409], ['expired', 401], ['unknown', 503], ['ok', 503]]) {
    let recorded;
    const rpc = async (action, params) => { recorded = { action, params }; return { status }; };
    const request = post(bytes);
    const result = await check(await publishResearch(request, { ...publisher, rpc }), code);
    assert.deepEqual(recorded, { action: 'research_publish_v1', params: {
      p_owner: identity().accountKey, p_snapshot: snapshot, p_hash: hash,
      p_nonce: request.headers.get('x-research-nonce'), p_sent_at: now / 1000,
    } });
    if (code === 200) assert.deepEqual(result, { status, hash });
  }
});

test('reject wrong targets, non-production, expired or altered envelopes before RPC', async () => {
  let calls = 0;
  const deps = { ...publisher, rpc: async () => { calls++; return { status: 'ok' }; } };
  for (const [options, code] of [
    [{ url: target + '?x=1' }, 403], [{ url: target.replace('https:', 'http:') }, 403],
    [{ headers: { host: 'example.invalid' } }, 403], [{ headers: { cookie: 'x=y' } }, 403],
    [{ skew: -181 }, 401], [{ skew: 181 }, 401], [{ nonce: 'A'.repeat(32) }, 401],
    [{ body: probe + '\n' }, 401], [{ headers: { 'x-research-signature': 'A'.repeat(85) + '=' } }, 401],
    [{ headers: { 'x-research-timestamp': '0' } }, 401],
    [{ headers: { 'content-type': 'text/plain' } }, 415], [{ headers: { 'content-encoding': 'gzip' } }, 415],
    [{ headers: { 'content-length': '262145' } }, 413], [{ headers: { 'content-length': '12' } }, 400],
  ]) await check(await publishResearch(post(probe, options), deps), code);
  await check(await publishResearch(post(), { ...deps, production: false }), 403);
  await check(await publishResearch(post(), { ...deps, publicKey: '' }), 503);
  await check(await publishResearch(post(), { ...deps, identity: () => ({ ...identity(), origin: 'https://preview.invalid' }) }), 403);
  assert.equal(calls, 0);
});

test('bound actual bytes and reject malformed UTF-8, invalid data or owner injection', async () => {
  let calls = 0;
  const deps = { ...publisher, rpc: async () => { calls++; return { status: 'ok' }; } };
  await check(await publishResearch(post(' '.repeat(262145)), deps), 413);
  for (const body of ['{', Buffer.from([0xff]), JSON.stringify({ ...JSON.parse(probe), owner: 'fake' }),
    JSON.stringify({ ...researchFixture(), accountKey: 'fake' }), JSON.stringify({ ...researchFixture(), series: [] }),
    JSON.stringify({ ...researchFixture(), computedAtUtc: '2026-12-11T22:04:00.000Z' })]) {
    await check(await publishResearch(post(body), deps), 400);
  }
  assert.equal(calls, 0);
  await check(await publishResearch(post(probe.padEnd(262144)), deps), 200);
  assert.equal(calls, 1);
});

test('read requires the session, same-origin metadata, enabled flag and one supported window', async () => {
  let calls = 0;
  const deps = { ...reader, rpc: async () => { calls++; return { snapshot: null }; } };
  await check(await latestResearch(get(), { ...deps, authenticated: async () => false }), 401);
  await check(await latestResearch(get(), { ...deps, disabled: true }), 503);
  for (const headers of [{}, { 'sec-fetch-site': 'cross-site', origin }, { origin: 'https://example.invalid' },
    { 'sec-fetch-site': 'same-origin', referer: 'https://example.invalid/' }]) {
    await check(await latestResearch(get('window=21', headers), deps), 403);
  }
  for (const query of ['', 'window=021', 'window=28', 'window=21&window=21', 'window=21&owner=bad']) {
    await check(await latestResearch(get(query), deps), 400);
  }
  assert.equal(calls, 0);
});

test('read separates empty, ready, stale, wrong window, invalid and unavailable results', async () => {
  const snapshot = researchFixture();
  const calls = [];
  const rpc = async (action, params) => { calls.push({ action, params }); return { snapshot }; };
  const deps = { ...reader, rpc };
  assert.deepEqual(await check(await latestResearch(get(), deps), 200), { status: 'ready', snapshot });
  assert.deepEqual(calls, [{ action: 'research_latest_v1', params: { p_owner: identity().accountKey, p_window: 21 } }]);
  assert.deepEqual(await check(await latestResearch(get(), { ...deps, now: () => now + 30 * 86400000 }), 200),
    { status: 'stale', snapshot });
  for (const days of [21, 63, 126, 252]) {
    const empty = await latestResearch(get('window=' + days, { origin }), { ...deps, rpc: async () => ({ snapshot: null }) });
    assert.deepEqual(await check(empty, 200), { status: 'empty', snapshot: null });
  }
  await check(await latestResearch(get('window=63'), deps), 503);
  await check(await latestResearch(get(), { ...deps, rpc: async () => ({ snapshot: {} }) }), 503);
  const broken = async () => { throw Error('sensitive database details'); };
  for (const response of [await latestResearch(get(), { ...deps, rpc: broken }),
    await publishResearch(post(), { ...publisher, rpc: broken })]) {
    assert.doesNotMatch(JSON.stringify(await check(response, 503)), /sensitive/);
  }
});
