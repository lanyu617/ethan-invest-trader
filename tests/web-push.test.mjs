import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, createPublicKey, randomBytes, verify } from 'node:crypto';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import { config } from '../server/config.mjs';
import { pushEndpoint, sendMarketPush } from '../src/server/web-push.ts';

const origin = 'https://app.example';
const apple = 'https://web.push.apple.com/Test_token-A';
const message = { title:'ETHAN', body:'test-push-content', tag:'opening' };
const subscription = {
  endpoint:apple, expirationTime:null,
  keys:{ auth:randomBytes(16).toString('base64url'), p256dh:createECDH('prime256v1').generateKeys().toString('base64url') },
};

function fixture(t) {
  const env = { LOCAL_DEV:'', APP_ORIGIN:origin, APP_USERNAME:'fixture-owner',
    APP_PASSWORD_HASH:'scrypt$'+'0'.repeat(32)+'$'+'0'.repeat(128), APP_SESSION_SECRET:randomBytes(32).toString('hex'),
    APP_SESSION_DAYS:'30', SUPABASE_URL:'https://db.example', SUPABASE_SERVICE_ROLE_KEY:'mock' };
  const old = { ...process.env };
  Object.assign(process.env,env);
  t.after(()=>{for (const k of Object.keys(env)) { if (old[k]===undefined) delete process.env[k]; else process.env[k]=old[k]; }});
  const records = new Map(), pushes = [];
  const f = { records, pushes, status:201, ready:true };
  t.mock.method(globalThis, 'fetch', async (url,init)=>{
    if (url.pathname==='/rest/v1/rpc/ethan_session_get') return Response.json({ account_key:config().accountKey, expires_at:Date.now()+60000 });
    assert.equal(url.pathname,'/rest/v1/rpc/ethan_push');
    const { op, owner, target, details } = JSON.parse(init.body);
    assert.equal(owner,config().accountKey);
    if (op==='ready') return Response.json(f.ready);
    if (op==='check') return Response.json(records.has(target));
    if (op==='subscribe') records.set(target,details);
    else if (op==='remove') records.delete(target);
    else assert.fail('Unknown push operation');
    return Response.json(true);
  });
  t.mock.method(https,'request',(url,options,receive)=>{
    const req = new EventEmitter();
    req.end = data=>{
      pushes.push({ url, options, data });
      if (f.status===0) req.emit('error',new Error('mock transport error'));
      else receive({ statusCode:f.status, resume(){} });
    };
    return req;
  });
  f.call = (method='GET',data,headers={})=>pushEndpoint(new Request(origin+'/api/push',{
    method, headers:{ cookie:'__Host-ethan_session='+'a'.repeat(64), 'content-type':'application/json',
      ...(method==='GET'?{}:{origin}), ...headers }, body:JSON.stringify(data),
  }));
  return f;
}

test('push registration is private, origin-bound and account-scoped',async t=>{
  const f = fixture(t);
  for (const method of ['GET','POST','DELETE']) {
    const data = method==='GET'?undefined:method==='POST'?{subscription}:{endpoint:apple};
    assert.equal((await f.call(method,data,{cookie:''})).status,401);
    assert.equal((await f.call(method,data,{origin:'https://other.example'})).status,403);
    assert.equal((await f.call(method,data,{'sec-fetch-site':'cross-site'})).status,403);
  }
  assert.equal((await f.call('POST',{subscription},{origin:''})).status,403);
  assert.equal((await f.call('POST',{subscription,check:apple})).status,400);
  assert.equal((await f.call('POST','x')).status,400);
  assert.equal((await f.call('POST',{check:'x'.repeat(4097)})).status,413);
  assert.equal((await f.call('POST',{subscription},{'content-type':'text/plain'})).status,415);
  assert.equal(f.records.size,0);
  const check = async()=> (await f.call('POST',{check:apple})).json();
  assert.deepEqual(await check(),{subscribed:false});
  const saved = await f.call('POST',{subscription:{...subscription, extra:'discard'}});
  assert.deepEqual(await saved.json(),{ok:true});
  assert.deepEqual(f.records.get(apple),subscription);
  assert.deepEqual(await check(),{subscribed:true});
  assert.deepEqual(await (await f.call('DELETE',{endpoint:apple})).json(),{ok:true});
  assert.deepEqual(await check(),{subscribed:false});
  assert.equal(f.pushes.length,0);
});

test('VAPID key is stable, public only, signs encrypted requests and rotates with the secret',async t=>{
  const f = fixture(t);
  const response = await f.call();
  assert.match(response.headers.get('cache-control'),/no-store/);
  const { publicKey } = await response.json();
  const point = Buffer.from(publicKey,'base64url');
  assert.equal(point.length,65);
  assert.equal(point[0],4);
  assert.deepEqual(await (await f.call()).json(),{publicKey,configured:true});
  f.ready=false;
  assert.deepEqual(await (await f.call()).json(),{publicKey,configured:false});
  assert.equal(await sendMarketPush(subscription,message),'sent');
  const { url, options, data } = f.pushes[0];
  assert.equal(url,apple);
  assert.equal(options.method,'POST');
  assert(options.signal instanceof AbortSignal);
  assert.equal(Number(options.headers.TTL),600);
  assert.equal(options.headers['Content-Encoding'],'aes128gcm');
  assert(data.length>0 && !data.includes(message.body));
  const [,jwt,k] = /^vapid t=(.+), k=(.+)$/.exec(options.headers.Authorization);
  assert.equal(k,publicKey);
  const [header,body,signature] = jwt.split('.');
  const claims = JSON.parse(Buffer.from(body,'base64url').toString());
  assert.equal(claims.aud,new URL(apple).origin);
  assert.equal(claims.sub,'https://ethaninvesttrader.vercel.app');
  const key = createPublicKey({ format:'jwk', key:{ kty:'EC', crv:'P-256',
    x:point.subarray(1,33).toString('base64url'), y:point.subarray(33).toString('base64url') } });
  assert(verify('sha256',Buffer.from(header+'.'+body),{key,dsaEncoding:'ieee-p1363'},Buffer.from(signature,'base64url')));
  process.env.APP_SESSION_SECRET=randomBytes(32).toString('hex');
  assert.notEqual((await (await f.call()).json()).publicKey,publicKey);
});

test('reject untrusted destinations, malformed points and credentials both at ingress and before delivery',async t=>{
  const f=fixture(t);
  const invalid = [
    ...['http://web.push.apple.com/abc','https://web.push.apple.com.evil.example/abc','https://127.0.0.1/abc',
      'https://web.push.apple.com:444/abc','https://name@web.push.apple.com/abc',apple+'#x',apple+'?x',
      'https://fcm.googleapis.com/fcm/send/../other','https://fcm.googleapis.com/other','https://invalidnotify.windows.com/w/?token=X',
      apple+'x'.repeat(2048)].map(endpoint=>({...subscription,endpoint})),
    { ...subscription, keys:{...subscription.keys,auth:'bad'} },
    { ...subscription, keys:{...subscription.keys,p256dh:Buffer.alloc(65,4).toString('base64url')} },
    { ...subscription, expirationTime:'tomorrow' },
  ];
  for (const sub of invalid) {
    const res = await f.call('POST',{subscription:sub});
    assert.equal(res.status,400);
    assert(!(await res.text()).includes(sub.endpoint));
    assert.equal(await sendMarketPush(sub,message),'failed');
  }
  assert.equal(await sendMarketPush({...subscription,expirationTime:Date.now()-1000},message),'expired');
  assert.equal(f.records.size,0);
  assert.equal(f.pushes.length,0);
});

test('provider responses expire only revoked subscriptions, with no automatic redirection or retry',async t=>{
  const f=fixture(t);
  for (const endpoint of [apple, 'https://fcm.googleapis.com/fcm/send/AA:BB_', 'https://fcm.googleapis.com/wp/AA:BB',
    'https://updates.push.services.mozilla.com/wpush/v2/ABC_-', 'https://wns2-test.notify.windows.com/w/?token=AB%2FC%3D']) {
    assert.equal(await sendMarketPush({...subscription,endpoint},message),'sent');
  }
  for (const status of [404,410,301,403,429,503,0]) {
    f.status=status;
    const before=f.pushes.length;
    assert.equal(await sendMarketPush(subscription,message),status===404 || status===410?'expired':'failed');
    assert.equal(f.pushes.length,before+1);
  }
});
