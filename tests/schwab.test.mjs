import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { get } from 'node:https';
import { authorize } from '../scripts/lib/schwab-callback.mjs';
import { brokerClient, callback } from '../src/server/schwab-client.ts';
import { schwabService } from '../src/server/schwab.ts';
import { schwabEndpoint } from '../src/server/schwab-endpoint.ts';
import { hashPassword } from '../server/auth.mjs';
import { authEndpoint } from '../src/server/endpoints.ts';

const credentials = { id: 'test-client', secret: 'test-secret' };
const owner = randomBytes(32).toString('hex');
const number = '9876543201';
const hash = 'private-hash';
const time = new Date(Date.now()-86400000).toISOString();
function fixture() {
  const data = {
    '/accountNumbers': [{ accountNumber: number, hashValue: hash }],
    '': [{ securitiesAccount: { type: 'CASH', accountNumber: number, currentBalances: {
      liquidationValue: 1500, cashBalance: 500, cashAvailableForTrading: 475,
    }, positions: [{ instrument: { symbol: 'TQQQ' }, longQuantity: 10, shortQuantity: 0, averagePrice: 89, marketValue: 1000 }] } }],
    '/private-hash/transactions': [{ activityId: 100, time, status: 'VALID', type: 'TRADE', netAmount: 200.12, transferItems: [
      { instrument: { assetType: 'CURRENCY', symbol: 'CURRENCY_USD' }, feeType: 'COMMISSION', amount: 0 },
      { instrument: { symbol: 'TQQQ', assetType: 'EQUITY' }, amount: -2, price: 100.06 },
    ] }],
    '/private-hash/orders': [{ status: 'FILLED', childOrderStrategies: [{ orderStrategyType: 'OCO', childOrderStrategies: [
      { status: 'CANCELED' }, { status: 'WORKING', remainingQuantity: 3, price: 105, orderType: 'LIMIT',
        orderId: 9000, orderLegCollection: [{ instruction: 'SELL', quantity: 5, instrument: { symbol: 'TQQQ' } }] },
    ] }] }, { status: 'REJECTED' }, { status: 'WORKING', orderId: 9000, remainingQuantity: 3, price: 105, orderType: 'LIMIT',
      orderLegCollection: [{ instruction: 'SELL', quantity: 5, instrument: { symbol: 'TQQQ' } }] }],
  };
  const calls = [];
  const request = async (url, options) => {
    const path = new URL(url).pathname;
    calls.push({ url: new URL(url), ...options });
    if (path === '/v1/oauth/token') return Response.json({
      access_token: 'access-private-' + calls.length, refresh_token: 'refresh-private-' + calls.length, expires_in: 1800,
    });
    return Response.json(data[path.slice('/trader/v1/accounts'.length)]);
  };
  return { data, calls, request };
}

async function directory(t) {
  await mkdir('.local-data', { recursive: true });
  const dir = await mkdtemp('.local-data/test-schwab-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('OAuth uses the exact callback, one decoding pass and a single-use state', async () => {
  const codes = [];
  let start, fingerprint;
  const ready = Promise.withResolvers();
  const done = authorize(credentials.id, async code => codes.push(code), (url, fp) => {
    start = url; fingerprint = fp; ready.resolve();
  }, 10000);
  await Promise.race([ready.promise, done]);
  const visit = url => new Promise((resolve, reject) => {
    get(url, { rejectUnauthorized: false, agent: false }, res => {
      assert.equal(res.socket.getPeerCertificate().fingerprint256, fingerprint);
      res.resume();
      resolve(res);
    }).on('error', reject);
  });
  assert.equal((await visit(callback + '/?state=no&code=x')).statusCode, 400);
  const redirect = new URL((await visit(start)).headers.location);
  assert.equal(redirect.origin + redirect.pathname, 'https://api.schwabapi.com/v1/oauth/authorize');
  assert.equal(redirect.searchParams.get('redirect_uri'), callback);
  assert.equal(redirect.searchParams.get('client_id'), credentials.id);
  assert.equal((await visit(start)).statusCode, 400);
  assert.equal((await visit(callback + '/?state=no&code=x')).statusCode, 400);
  const state = redirect.searchParams.get('state');
  assert.ok(state);
  assert.equal((await visit(callback + '/?state=' + state + '&code=x%2By%40')).statusCode, 200);
  await done;
  assert.deepEqual(codes, ['x+y@']);
});

function database() {
  const db = { sealed: null, lease: null, active: false, key: randomBytes(32), tickets: new Set(['probe', 'active']) };
  db.rpc = async (op, token, payload) => {
    if (op === 'claim') return db.tickets.delete(token) ? { probe: token === 'probe' } : null;
    if (op === 'read') return { sealed: db.sealed };
    if (op === 'lock') {
      if (db.lease) return null;
      db.lease = token;
      return { sealed: db.sealed };
    }
    if (op === 'disconnect') { db.lease = db.sealed = null; db.active = false; return true; }
    if (token !== db.lease) return false;
    if (op === 'save') Object.assign(db, payload);
    if (op === 'release') db.lease = null;
    return true;
  };
  return db;
}

test('saves only encrypted cloud data, excludes secrets, handles nested orders, dispatch and disconnect', async () => {
  const db = database();
  const { calls, request } = fixture();
  const service = schwabService(db.key, db.rpc, request);
  assert.equal((await service.sync('auto')).status, 'login');
  await service.login(credentials, 'code+@');
  assert.equal((await service.sync('auto')).snapshot, undefined);
  assert.equal(await service.run('bad'), 401);
  assert.equal(await service.run('probe'), 200);
  assert.equal(calls.length, 1);
  assert.equal(await service.run('active'), 200);
  assert.equal(await service.run('active'), 401);
  const view = await service.sync('auto');
  const a = view.snapshot.accounts[0];
  assert.deepEqual([a.suffix, a.cash, a.liquidation, a.available], ['3201', 500, 1500, 475]);
  assert.equal(a.positions[0].long, 10);
  assert.deepEqual(a.trades[0].legs, [{ symbol: 'TQQQ', amount: -2, price: 100.06 }]);
  assert.equal(a.orders.length, 1);
  assert.equal(a.orders[0].remaining, 3);
  assert.equal(a.orders[0].legs[0].action, 'SELL');
  assert.doesNotMatch(JSON.stringify(view), /9876543201|private|test-client|test-secret/);
  assert.equal(calls[0].body.get('code'), 'code+@');
  assert.equal(calls[0].body.get('redirect_uri'), callback);
  assert.equal(calls[0].headers.Authorization, 'Basic ' + Buffer.from('test-client:test-secret').toString('base64'));
  assert.equal(calls.length, 5);
  assert.ok(calls.every(c => c.url.origin === 'https://api.schwabapi.com' && c.redirect === 'error'
    && (c.url.pathname === '/v1/oauth/token' ? c.method === 'POST' : c.method === 'GET')));
  const query = calls.find(c => c.url.pathname.endsWith('transactions')).url.searchParams;
  for (const type of ['TRADE', 'DIVIDEND_OR_INTEREST', 'WIRE_IN', 'JOURNAL']) assert.ok(query.get('types').split(',').includes(type));
  assert.equal(Date.parse(query.get('endDate')) - Date.parse(query.get('startDate')), 360*86400000);
  assert.deepEqual(await service.sync('auto'), view);
  assert.equal(calls.length, 5);
  const raw = Buffer.from(db.sealed, 'base64');
  assert.doesNotMatch(raw.toString(), /TQQQ|private|test-secret/);
  await assert.rejects(schwabService(randomBytes(32), db.rpc, request).sync('auto'), { status: 409 });
  raw[20] ^= 1;
  db.sealed = raw.toString('base64');
  await assert.rejects(service.sync('refresh'), { status: 409 });
  await service.sync('disconnect');
  assert.equal((await service.sync('auto')).status, 'login');
});

test('token rotation survives partial failure, disconnected session cannot auto-recover', async t => {
  const db = database();
  const { request, calls } = fixture();
  let reject = false;
  const service = schwabService(db.key, db.rpc, async (url, opts) => {
    if (opts.headers.Authorization === 'Bearer access-private-1') return new Response(null, { status: 401 });
    if (url.endsWith('/token') && reject) return Response.json({ error: 'invalid_grant' }, { status: 400 });
    return request(url, opts);
  });
  await service.login(credentials, 'test');
  const view = await service.sync('scheduled');
  assert.equal(view.snapshot.accounts.length, 1);
  assert.equal(calls[1].body.get('refresh_token'), 'refresh-private-1');
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 1800000 });
  const failing = schwabService(db.key, db.rpc, async (url, opts) => {
    if (url.includes('/transactions')) return new Response('do not leak', { status: 500 });
    return request(url, opts);
  });
  const stale = await failing.sync('scheduled');
  assert.match(stale.warning, /同步失败/);
  assert.deepEqual(stale.snapshot, view.snapshot);
  assert.equal(calls[6].body.get('refresh_token'), 'refresh-private-2');
  const refreshed = await service.sync('scheduled');
  assert.equal(refreshed.authorized, view.authorized);
  assert.ok(refreshed.snapshot.at > view.snapshot.at);
  assert.equal(calls.at(-1).headers.Authorization, 'Bearer access-private-7');
  reject = true;
  t.mock.timers.tick(1800000);
  assert.equal((await service.sync('refresh')).status, 'login');
  assert.equal(db.active, false);
  assert.match((await service.sync('auto')).warning, /授权失效/);
});

test('failed updates retain the last complete snapshot and concurrent sync is rejected', async t => {
  const db = database();
  const { request, data } = fixture();
  const service = schwabService(db.key, db.rpc, request);
  await service.login(credentials, 'test');
  const first = await service.sync('refresh');
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 600000 });
  data[''][0].securitiesAccount.currentBalances = {};
  const stale = await service.sync('scheduled');
  assert.match(stale.warning, /不完整/);
  assert.deepEqual(stale.snapshot, first.snapshot);
  assert.match((await service.sync('auto')).warning, /不完整/);
  db.lease = 'occupied';
  await assert.rejects(service.sync('scheduled'), { status: 409 });
});

test('multi-account matching by account number, invalid hash stops reads', async () => {
  const { data, request } = fixture();
  data['/accountNumbers'].unshift({ accountNumber: '12343201', hashValue: 'other' });
  data[''].push({ securitiesAccount: { accountNumber: '12343201', type: 'MARGIN', currentBalances: { buyingPower: 300 } } });
  data['/other/transactions'] = [];
  data['/other/orders'] = [];
  const client = brokerClient(credentials, request);
  const { accounts } = await client.snapshot('x');
  assert.deepEqual(accounts.map(a => [a.suffix, a.trades.length]), [['3201', 1], ['3201', 0]]);
  assert.notEqual(accounts[0].id, accounts[1].id);
  data['/accountNumbers'][0].hashValue = '../place-order';
  await assert.rejects(client.snapshot('x'), { kind: 'data' });
});

test('endpoint requires local origin, session and known mode, never receives credentials from client', async t => {
  const dir = await directory(t);
  const origin = 'http://localhost:4173';
  Object.assign(process.env, {
    LOCAL_DEV: '1', NODE_ENV: 'development', VERCEL: '', APP_USERNAME: 'isolated',
    APP_PASSWORD_HASH: await hashPassword(owner), APP_SESSION_SECRET: owner, APP_ORIGIN: origin,
    LOCAL_DATA_FILE: join(dir, 'test.json'), SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '',
    SCHWAB_CLIENT_ID: '', SCHWAB_CLIENT_SECRET: '',
  });
  const post = (payload, cookie = '', from = origin) => new Request(origin, {
    method: 'POST', headers: { cookie, origin: from, host: 'localhost:4173', 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  assert.equal((await schwabEndpoint(post({ mode: 'auto' }))).status, 401);
  assert.equal((await schwabEndpoint(post({}, '', 'https://example.org'))).status, 403);
  const login = await authEndpoint(post({ username: 'isolated', password: owner }));
  const cookie = login.headers.get('set-cookie').split(';')[0];
  assert.equal((await schwabEndpoint(post({ mode: 'placeOrder' }, cookie))).status, 400);
  const response = await schwabEndpoint(post({ mode: 'auto' }, cookie));
  assert.match(response.headers.get('cache-control'), /no-store/);
  assert.deepEqual(await response.json(), { status: 'setup' });
});

test('transient order reads retry once; rate limits and token exchange never replay', async()=>{
  const {request}=fixture();
  let attempts=0;
  const client=brokerClient(credentials,async(url,opts)=>{
    if(url.includes('/orders') && ++attempts===1) return new Response(null,{status:503});
    return request(url,opts);
  });
  const snapshot=await client.snapshot('test');
  assert.equal(attempts,2);
  assert.equal(snapshot.accounts.length,1);
  let limited=0,posts=0;
  const busy=brokerClient(credentials,async(url,opts)=>{
    if(opts.method==='POST'){posts++;return new Response(null,{status:503});}
    if(url.includes('/orders')){limited++;return new Response(null,{status:429});}
    return request(url,opts);
  });
  await assert.rejects(busy.snapshot('test'),/busy/);
  await assert.rejects(busy.exchange({code:'test'}),/network/);
  assert.equal(limited,1);
  assert.equal(posts,1);
});

test('encrypted controls survive reauthorization, reject lost updates and reset reminder stages',async t=>{
  const db=database(),{request}=fixture(), hour=3600000;
  const stages=[];
  const service=schwabService(db.key,db.rpc,request,async(stage,sent)=>{
    if(!sent.includes(stage))stages.push(stage);
    return [...new Set([...sent,stage])];
  });
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  await service.login(credentials,'first');
  const {authorized,limits}=await service.sync('auto');
  const paused={...limits,cashFloor:100,paused:true};
  await service.setLimits(paused,limits);
  await assert.rejects(service.setLimits(limits,limits),{status:409});
  await assert.rejects(service.setLimits({...paused,cashFloor:-1},paused),{status:400});
  assert.doesNotMatch(Buffer.from(db.sealed,'base64').toString(),/cashFloor/);
  t.mock.timers.tick(145*hour);
  await service.sync('scheduled');
  t.mock.timers.tick(hour);
  const after=await service.sync('scheduled');
  assert.equal(after.authorized,authorized);
  assert.deepEqual(after.limits,paused);
  assert.equal(after.reminded,undefined);
  t.mock.timers.tick(17*hour);
  await service.sync('scheduled');
  await service.login(credentials,'new');
  const v=await service.sync('auto');
  assert.deepEqual(v.limits,paused);
  assert.ok(v.authorized>authorized);
  t.mock.timers.tick(145*hour);
  await service.sync('scheduled');
  assert.deepEqual(stages,['day','soon','day']);
});
