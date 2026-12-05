import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import fs from 'node:fs';
import {createScheduledCheck} from '../src/server/scheduled-check.ts';

function fixture(overrides={}) {
 const secret=randomBytes(32).toString('hex');const calls={database:0,market:0,logs:[]};
 const handler=createScheduledCheck({secret:()=>secret,
  readDatabase:async()=>{calls.database++;return {version:12,state:{reviewNote:'private-note-do-not-log',ledger:[{private:'trade'}]}};},
  fetchMarket:async()=>{calls.market++;return {price:49.39,at:'2026-12-04T21:00:01Z',source:'fixture',marks:[],splits:[]};},
  now:()=>new Date('2026-12-05T22:05:00Z'),log:report=>calls.logs.push(report),...overrides,
 });
 const request=token=>new Request('https://test.example/api/cron/check/morning',{headers:{authorization:token??`Bearer ${secret}`}});
 return {handler,calls,request,secret};
}
test('cron fails closed without a matching secret and does not accept browser cookies or user-agent',async()=>{
 const {handler,calls,request}=fixture();
 for(const r of [request(''),request('Bearer wrong'),new Request('https://test.example/api/cron/check/morning',{headers:{cookie:'ethan_session=fake','user-agent':'vercel-cron/1.0'}})])assert.equal((await handler(r,'morning')).status,401);
 assert.equal(calls.database,0);assert.equal(calls.market,0);assert.equal(calls.logs.length,0);
 const missing=fixture({secret:()=>undefined});assert.equal((await missing.handler(missing.request(),'morning')).status,401);
 const unknown=await handler(request(),'unknown');assert.equal(unknown.status,404);assert.equal(calls.database,0);
});
test('cron queries both services without exposing or rewriting private data',async()=>{
 const {handler,calls,request,secret}=fixture();const response=await handler(request(),'morning');
 assert.equal(response.status,200);assert.match(response.headers.get('cache-control'),/no-store/);
 const body=await response.json();assert.equal(body.ok,true);assert.equal(body.market.priceUSD,49.39);assert.equal(calls.database,1);assert.equal(calls.market,1);
 for(const value of [body,calls.logs]){const text=JSON.stringify(value);assert(!text.includes('private-note'));assert(!text.includes('ledger'));assert(!text.includes(secret));}
});
test('Yahoo failure still performs the real database read and produces a failed run',async()=>{
 const {handler,calls,request}=fixture({fetchMarket:async()=>{throw Error('sensitive upstream details');}});
 const response=await handler(request(),'evening');assert.equal(response.status,503);const body=await response.json();assert.equal(body.database.ok,true);assert.equal(body.market.ok,false);assert.equal(calls.database,1);assert(!JSON.stringify(body).includes('sensitive'));
});
test('database failure does not prevent quote checks or pretend the project is active',async()=>{
 const {handler,calls,request}=fixture({readDatabase:async()=>{throw Error('database credential detail');}});
 const response=await handler(request(),'afternoon');assert.equal(response.status,503);assert.equal(calls.market,1);assert.equal((await response.json()).database.ok,false);
 const empty=fixture({readDatabase:async()=>({state:null,version:0})});assert.equal((await empty.handler(empty.request(),'morning')).status,503);
});
test('all three Vercel schedules run individually once daily at the documented Beijing hours',()=>{
 const config=JSON.parse(fs.readFileSync(new URL('../vercel.json',import.meta.url),'utf8'));
 assert.deepEqual(config.crons.map(c=>c.schedule),['0 22 * * *','0 6 * * *','0 14 * * *']);
 assert.equal(new Set(config.crons.map(c=>c.path)).size,3);
 assert.deepEqual(config.crons.map(c=>(Number(c.schedule.split(' ')[1])+8)%24),[6,14,22]);
});
