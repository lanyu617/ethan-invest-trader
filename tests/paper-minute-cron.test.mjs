import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { config } from '../server/config.mjs';
import { paperMinuteRequest } from '../src/app/api/cron/paper-minute/handler.ts';
import { POST } from '../src/app/api/cron/paper-minute/route.ts';

const ticket=randomUUID();
const complete={paper:'saved',short:'duplicate',derivatives:'idle',portfolio:'saved',
  portfolioShort:'saved',portfolioDerivatives:'saved'};
const request=(body={ticket},type='application/json')=>new Request('https://app.invalid/api/cron/paper-minute',{
  method:'POST',headers:{'Content-Type':type},body:JSON.stringify(body)
});
const sample='2026-12-14T14:31:05Z';

async function exercise(instant=sample,opts={}) {
  const now=Date.parse(instant),log=[];
  const response=await paperMinuteRequest(request(),token=>{
    assert.equal(token,ticket);
    return {
      async ready() { log.push('ready'); return {paperReady:true,schwabReady:opts.ready??true}; },
      async run(t) {
        log.push(['run',t]);
        if(opts.throws) throw Error('private error');
        return opts.result??complete;
      },
      async work(op,payload) {
        if(op==='claim') {
          log.push('claim');
          if(opts.replay) return null;
          return {slot:opts.probe?null:Math.floor(now/60000)+(opts.offset??0)};
        }
        log.push([op,payload]);
        return !opts.lost;
      },
    };
  },()=>now);
  assert.equal(response.headers.get('Cache-Control'),'private, no-store');
  assert.deepEqual(await response.json(),{ok:response.status===200});
  return {status:response.status,log};
}

test('minute ticket requires a small JSON request, a valid UUID and an atomic claim',async()=>{
  let calls=0;
  for(const req of [request(null),request({ticket:'invalid'}),request({ticket},'text/plain'),
    request({ticket,extra:'x'.repeat(128)})]) {
    assert.equal((await paperMinuteRequest(req,()=>{calls++;})).status,401);
  }
  assert.equal(calls,0);
  assert.deepEqual(await exercise(sample,{replay:true}),{status:401,log:['claim']});
  assert.deepEqual(await exercise(sample,{offset:-1}),{status:200,log:['claim',['skipped',{}]]});
  assert.deepEqual(await exercise(sample,{offset:1}),{status:200,log:['claim',['skipped',{}]]});
});

test('read-only probes can verify storage outside market hours and never run a strategy',async()=>{
  const day='2026-12-25T17:00:00Z';
  assert.deepEqual(await exercise(day,{probe:true}),{
    status:200,log:['claim','ready',['verified',{paperReady:true,schwabReady:true}]]});
  assert.deepEqual(await exercise(day,{probe:true,ready:false}),{
    status:503,log:['claim','ready',['failed',{paperReady:true,schwabReady:false}]]});
});

test('the production route binds the account server-side and probes only the two read-only readiness RPCs',async t=>{
  const env={APP_USERNAME:'fixture',APP_PASSWORD_HASH:'scrypt$'+'0'.repeat(32)+'$'+'a'.repeat(128),
    APP_SESSION_SECRET:'x'.repeat(64),APP_ORIGIN:'https://app.invalid',APP_SESSION_DAYS:'1',
    SUPABASE_URL:'https://db.invalid',SUPABASE_SERVICE_ROLE_KEY:'fixture'};
  const original={...process.env};
  t.after(()=>{
    for(const key in env) {
      if(original[key]===undefined) delete process.env[key];
      else process.env[key]=original[key];
    }
  });
  Object.assign(process.env,env);
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    const args=JSON.parse(options.body);
    calls.push([url.pathname,args.op,args.owner,args.token]);
    return Response.json(args.op==='claim'?{slot:null}:true);
  });
  const response=await POST(request({ticket,owner:'from-client'}));
  assert.equal(response.status,200);
  const owner=config().accountKey;
  assert.notEqual(calls[2][2],owner); // Schwab uses its own derived vault key.
  assert.deepEqual(calls,[
    ['/rest/v1/rpc/ethan_paper_minute','claim',owner,ticket],
    ['/rest/v1/rpc/ethan_performance','ready',owner,undefined],
    ['/rest/v1/rpc/ethan_schwab','ready',calls[2][2],null],
    ['/rest/v1/rpc/ethan_paper_minute','verified',owner,ticket],
  ]);
});

test('minute checks cover regular trading through the closing minute in EST, EDT and half sessions',async()=>{
  for(const at of ['2026-12-14T14:30:05Z','2026-07-13T13:30:05Z','2026-12-14T21:00:59Z',
    '2026-07-13T20:00:05Z','2026-12-24T18:00:05Z']) {
    assert.deepEqual(await exercise(at),{status:200,log:['claim',['run',Date.parse(at)],['ok',complete]]},at);
  }
  for(const at of ['2026-12-25T15:30:05Z','2026-12-26T15:30:05Z','2026-12-24T18:01:00Z',
    '2026-12-14T21:01:00Z','2026-07-13T20:01:05Z']) {
    assert.deepEqual(await exercise(at),{status:200,log:['claim',['closed',{}]]},at);
  }
  assert.deepEqual(await exercise('2026-12-14T14:29:59Z'),{status:200,log:['claim',['skipped',{}]]});
});

test('only allowlisted engine outcomes survive and partial checks are observable',async()=>{
  const result={...complete,portfolio:'pending',short:'broker error with private details',cash:1234};
  const {status,log}=await exercise(sample,{result});
  assert.equal(status,200);
  assert.deepEqual(log.at(-1),['partial',{...complete,portfolio:'pending',short:'failed'}]);
  const failure=await exercise(sample,{throws:true});
  assert.equal(failure.status,503);
  assert.deepEqual(failure.log.at(-1),['failed',{}]);
  assert.equal((await exercise(sample,{result:{}})).status,503);
  assert.equal((await exercise(sample,{lost:true})).status,503);
});
