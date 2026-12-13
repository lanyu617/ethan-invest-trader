import test from 'node:test';
import assert from 'node:assert/strict';
import { alertSlot } from '../src/ai/market-alert.ts';
import { freshState } from '../src/core.ts';
import { isTradingDay } from '../src/ai/market-session.ts';
import { runWatch, scanMarket, summarize } from '../src/server/market-watch.ts';

const day='2026-12-14', at=Date.parse(day+'T15:30:00Z');
const slot=alertSlot(at);
const claim={slot:day+' 10:30',preferences:null,previous:99};
function data(time=at) {
  const stamp=new Date(time).toISOString();
  const bars=[];
  for(let t=at-86400000;bars.length<60;t-=86400000) {
    const d=new Date(t).toISOString().slice(0,10);
    if(isTradingDay(d)) bars.unshift({at:d+'T21:00:00Z',open:100,close:100,low:98,high:102,volume:100});
  }
  const quote={at:stamp,price:101,bars,marks:bars.map(b=>({at:b.at,price:b.close})),splits:[],
    session:{start:day+'T14:30:00Z',end:day+'T21:00:00Z'}};
  const plan={asOf:stamp,day,orders:[{side:'buy',price:90,id:'buy-9000'},{side:'sell',price:98,id:'sell-9800'}],
    expiresAt:new Date(time+900000).toISOString()};
  return {quote,masked:false,data:{dayPlan:plan}};
}
function setup() {
  const events=[],messages=[];
  const deps={
    now:()=>at,scan:async()=>data(),
    work:async(op,payload)=>{
      events.push({op,payload});
      if(op==='claim')return claim;
      if(op==='record')return ['old','ok','broken'].map(endpoint=>({endpoint}));
      return true;
    },
    send:async({endpoint},message)=>{
      messages.push(message);
      if(endpoint==='broken') throw Error('isolated');
      return endpoint==='old'?'expired':'sent';
    },
    remove:async endpoint=>events.push({op:'remove',endpoint})
  };
  return {events,messages,deps};
}

test('automatic scan reads the ledger once, uses the free research plan and never reserves model spend',async t=>{
  t.mock.method(Date,'now',()=>at);
  const calls=[],state=freshState(),{quote}=data();
  state.ledger=[{id:'fund',kind:'cash',at:'2026-01-05T16:00:00Z',price:10000,shares:0,fee:0,note:''}];
  const source={store:async op=>{calls.push(op);return {state};},market:async args=>{assert(args.force);return quote;}};
  const scan=await scanMarket(null,source);
  assert(scan.data.dayPlan.orders.length>0);
  assert.equal(scan.data.research.buyShares,65);
  assert.equal(scan.masked,false);
  assert(!scan.data.cost && !scan.data.content);
  state.preferences.mask=true;
  const limited=await scanMarket({risk:{reserveCash:10000,maxLossPct:15,maxPositionPct:90}},source);
  assert.equal(limited.data.research.buyShares,0);
  assert(limited.masked);
  assert.deepEqual(calls,['state_get','state_get']);
});

test('ticket consumed before scan, unique record committed before sending, delivery failures are isolated',async()=>{
  const {events,messages,deps}=setup();
  assert.equal(await runWatch(deps),200);
  assert.deepEqual(events.map(e=>e.op),['claim','record','remove','done']);
  assert.equal(events[2].endpoint,'old');
  assert.deepEqual(events.at(-1).payload,{preview:true,quote:true,sent:1,failed:1,expired:1});
  assert.equal(messages.length,3);
  assert.match(messages[0].title,/较昨收 \+1.00%/);
  assert.match(messages[0].body,/较上次 \+2.02%/);
  assert.match(messages[0].body,/限价买/);
  assert.match(messages[0].body,/止盈卖/);
  assert.deepEqual(Object.keys(events[1].payload).sort(),['at','body','price','tag','title']);
  for(const step of ['claim','record']) {
    const x=setup(),work=x.deps.work;
    x.deps.work=op=>op===step?null:work(op);
    assert.equal(await runWatch(x.deps),step==='claim'?401:200);
    assert.equal(x.messages.length,0);
  }
});

test('holiday, duplicate, probe and stale callbacks cannot broadcast live orders',async()=>{
  const x=setup();
  x.deps.now=()=>Date.parse('2026-12-25T15:30:00Z');
  x.deps.scan=()=>assert.fail('no quote on holiday');
  await runWatch(x.deps);
  assert.deepEqual(x.events.map(e=>e.op),['claim','skipped']);
  const p=setup(),work=p.deps.work;
  p.deps.work=(op,details)=>op==='claim'?{...claim,slot:'probe-sample'}:work(op,details);
  await runWatch(p.deps);
  assert.equal(p.events[0].op,'verified');
  assert.equal(p.messages.length,0);
  const fail=setup();
  fail.deps.scan=async()=>{throw Error('No quote')};
  await runWatch(fail.deps);
  assert.equal(fail.events.at(-1).op,'retry');
  assert.equal(fail.messages.length,0);
  fail.deps.now=()=>at+4*60000;
  await runWatch(fail.deps);
  assert.match(fail.messages[0].body,/待更新/);
  assert.doesNotMatch(fail.messages[0].body,/待挂/);
});

test('same-day AI veto and marks affect reminders and roll off on the next trading day',()=>{
  const prefs={day,handledIds:['sell-9800'],holdBuys:true};
  const msg=preferences=>summarize(slot,{...claim,preferences},data(),at).message;
  assert.doesNotMatch(msg(prefs).body,/限价买|止盈卖/);
  assert.match(msg(prefs).body,/暂缓新增/);
  assert.match(msg({...prefs,day:'2026-12-11'}).body,/限价买.*止盈卖/);
  assert.doesNotMatch(msg({...prefs,holdBuys:false,conflict:true}).body,/待挂/);
});

test('closing summary compares the previous day even if today has closed, and never creates orders',()=>{
  const closeTime=Date.parse(day+'T21:00:00Z'),close=alertSlot(closeTime);
  const scan=data(closeTime);
  scan.quote.marks.push({at:close.at,price:101});
  const summary=summarize(close,claim,scan,closeTime);
  assert.equal(summary.retry,false);
  assert.match(summary.message.title,/收盘.*\+1.00%/);
  assert.doesNotMatch(summary.message.body,/待挂/);
  assert(summarize(close,claim,data(closeTime-1000),closeTime).retry);
});
