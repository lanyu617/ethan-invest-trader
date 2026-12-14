import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchFuture, fetchOption } from '../src/server/derivative-market.ts';

const day='2026-12-14', now=Date.parse(day+'T15:30Z');
const sample={day,now}, option={...sample,spot:635.33,right:'call'};
const iso=ms=>new Date(ms).toISOString();
function mockQuotes(t,overrides=()=>({})){
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    const u=new URL(url),symbol=u.pathname.split('/').at(-1);
    calls.push({u,options,symbol});
    const future=symbol.startsWith('MNQ');
    const patch=overrides(calls.length,symbol);
    if(patch instanceof Response) return patch;
    const meta={symbol,currency:'USD',exchangeName:future?'CME':'OPR',instrumentType:future?'FUTURE':'OPTION',
      regularMarketTime:(now-15*60000)/1000,regularMarketPrice:future?26433.25:6.309999942,...patch};
    return Response.json({chart:{error:null,result:[{meta}]}});
  });
  return calls;
}

test('use the next trading day, frozen nearest strike and dated quarterly MNQ last trade',async t=>{
  const calls=mockQuotes(t),at=iso(now-15*60000);
  assert.deepEqual(await fetchOption(option),{kind:'option',right:'call',strike:635,
    expiry:'2026-12-15',symbol:'QQQ261215C00635000',at,last:6.31});
  assert.deepEqual(await fetchFuture(sample),{kind:'future',expiry:'2027-03-19',
    symbol:'MNQH27.CME',price:26433.25,at});
  for(const {u,options} of calls){
    assert.equal(u.hostname,'query1.finance.yahoo.com');
    assert.equal(u.search,'?interval=1m&range=1d');
    assert.equal(options.cache,'no-store');
    assert.equal(options.redirect,'error');
  }
});

test('weekend, holiday, early close and daylight saving apply to both markets',async t=>{
  let time=Date.parse('2026-12-24T18:00Z');
  const calls=mockQuotes(t,()=>({regularMarketTime:time/1000}));
  const christmas={day:'2026-12-24',now:time+3000};
  assert.equal((await fetchOption({...christmas,spot:634.5,right:'put'})).symbol,'QQQ261228P00635000');
  time+=1000;
  assert.equal(await fetchFuture(christmas),null);
  time=Date.parse('2026-06-10T13:30Z');
  const june={day:'2026-06-10',now:time+15000};
  const before=await fetchFuture(june);
  assert.equal(before.expiry,'2026-06-18');
  assert.equal(before.symbol,'MNQM26.CME');
  time+=86400000;
  const next={day:'2026-06-11',now:time+15000};
  assert.equal((await fetchFuture(next)).symbol,'MNQU26.CME');
  assert.equal((await fetchFuture({...next,held:before})).symbol,'MNQM26.CME');
  const n=calls.length;
  for(const invalid of ['2026-12-25','2026-12-26','2026-02-31','not-a-day']){
    assert.equal(await fetchOption({...option,day:invalid}),null);
    assert.equal(await fetchFuture({...sample,day:invalid}),null);
  }
  assert.equal(calls.length,n);
});

test('never switch a held contract on a new signal or when a mark is missing',async t=>{
  const calls=mockQuotes(t);
  const held=await fetchOption(option);
  assert.deepEqual(await fetchOption({...option,spot:670,held}),held);
  const future=await fetchFuture(sample);
  assert.equal(await fetchOption({...option,right:'put',held}),null);
  assert.equal(await fetchOption({...option,held:{...held,symbol:'QQQ261215C00636000'}}),null);
  assert.equal(await fetchOption({...option,held:{...held,expiry:'2026-12-11'}}),null);
  assert.equal(await fetchFuture({...sample,held:{...future,symbol:'MNQ=F'}}),null);
  assert.equal(await fetchFuture({...sample,held:{...future,expiry:'2027-03-18'}}),null);
  assert.equal(await fetchOption({...option,spot:NaN}),null);
  assert.equal(calls.length,3);
});

test('reject stale, future, off-session, crossed-source or invalid prices',async t=>{
  let patch={};
  mockQuotes(t,()=>patch);
  for(patch of [{currency:'EUR'},{symbol:'QQQ'},{instrumentType:'ETF'},{exchangeName:'NYQ'},
    {regularMarketTime:now/1000+1},{regularMarketTime:now/1000-1200},{regularMarketTime:'123'},
    {regularMarketPrice:0},{regularMarketPrice:'4.20'},{regularMarketPrice:null}]){
    assert.equal(await fetchOption(option),null);
    assert.equal(await fetchFuture(sample),null);
  }
  patch={regularMarketPrice:26433.24};
  assert.equal(await fetchFuture(sample),null);
  patch={regularMarketTime:Date.parse(day+'T14:29Z')/1000};
  assert.equal(await fetchOption({...option,now:Date.parse(day+'T14:31Z')}),null);
});

test('fall back to the second host for the same symbol only, with no estimated fill',async t=>{
  const calls=mockQuotes(t,n=>n===2?{}:new Response(null,{status:429}));
  const held=await fetchOption(option);
  assert.equal(held.last,6.31);
  assert.equal(await fetchOption({...option,held}),null);
  assert.deepEqual(calls.map(r=>r.u.hostname.split('.')[0]),['query1','query2','query1','query2']);
  assert(calls.every(x=>x.symbol===held.symbol));
});
