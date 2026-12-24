import test from 'node:test';
import assert from 'node:assert/strict';
import { newSession } from '../src/ai/paper-engine.ts';
import { marketTime, earlyClose } from '../src/ai/market-clock.mjs';
import { isTradingDay, nextDay } from '../src/ai/market-session.ts';
import { recordPerformance, performanceHistory, performanceDay, summarizePerformance } from '../src/server/performance.ts';

function fakeStorage() {
  const state={revision:0,state:null};
  const sessions=new Map();
  async function db(op,payload){
    if(op==='read') return structuredClone(state);
    if(op==='save') {
      if(payload.revision!==state.revision) return false;
      state.revision++;
      state.state=structuredClone(payload.state);
      for(const d of payload.days) sessions.set(d.day,structuredClone(d));
      return true;
    }
    if(op==='history') return {points:[...sessions.values()].map(d=>d.point),details:[...sessions.values()].map(d=>d.detail).reverse()};
    if(op==='detail') return sessions.get(payload.day)??null;
    throw Error('Unexpected simulation op');
  }
  return {db,state,sessions};
}
function tick(day,slot,decision=null){
  const {start,end}=newSession(day);
  const observed=Date.parse(marketTime(day,...slot.split(':').map(Number)))+1000;
  const bars=[];
  for(let d=nextDay(day,-1);bars.length<60;d=nextDay(d,-1)) if(isTradingDay(d)) {
    bars.unshift({at:marketTime(d,earlyClose(d)?13:16),open:100,close:100,high:102,low:98,volume:100});
  }
  const q={source:'fixtures',at:new Date(observed).toISOString(),price:100,session:{start,end},
    marks:bars.map(b=>({at:b.at,price:b.close})),bars,splits:[]};
  return {day,observed,slot,tqqq:q,qqq:q,now:observed+30000,decision};
}
function series(day){
  const s=Date.parse(marketTime(day,9,30));
  return Array.from({length:390},(_,i)=>({at:new Date(s+60000*i).toISOString(),open:100,low:i===101?91:100,high:101,close:100}));
}
const first='2026-12-14',second='2026-12-15',owner='test';
test('Cumulative account difference uses net equity, attribution uses only valid completed matched days',()=>{
  const sample=(equity,impact,more={})=>({equity:{hold:10000,rules:9900,ai:equity},impact,closed:true,reviewed:true,
    deferred:true,incomplete:false,utilization:{hold:98,rules:39,ai:14},trades:{hold:0,rules:1,ai:2},...more});
  const result=summarizePerformance({details:[],points:[
    sample(12000,150),sample(9000,-100),sample(11000,800,{incomplete:true}),sample(11100,500,{closed:false})
  ]});
  assert.equal(result.metrics.ai.drawdownPct,-25);
  assert.equal(result.metrics.ai.utilizationPct,14);
  assert.equal(result.metrics.ai.trades,8);
  assert.equal(result.gaps,1);
  assert.deepEqual(result.attribution,{reviews:4,deferrals:4,avoided:1,missed:1,avoidedUsd:150,missedUsd:100,difference:1200});
});
test('concurrent slot writers commit once, repeated reads and late arrivals cannot alter paper data',async()=>{
  const {db,state,sessions}=fakeStorage();
  const t=tick(first,'09:32');
  const record=()=>recordPerformance(owner,t,db,async d=>series(d));
  assert.deepEqual((await Promise.all([record(),record()])).sort(),['duplicate','saved']);
  assert.equal(state.revision,1);
  assert.equal(sessions.get(first).bars.length,2);
  assert.equal(sessions.get(first).detail.orders.filter(o=>o.fill).length,0);
  const stub=async()=>{throw Error('bars down');};
  assert.equal(await recordPerformance(owner,tick(first,'10:00'),db,stub),'partial');
  assert.equal((await performanceHistory(owner,db)).gaps,1);
  assert.equal(await record(), 'duplicate');
  assert.equal(state.revision,2);
  assert.equal(await performanceDay(owner,second,db),null);
});
test('unconfirmed closing price prevents attribution, the next session reconciles and carries trades once',async t=>{
  const old=process.env.APP_SESSION_SECRET;
  process.env.APP_SESSION_SECRET='isolated'.repeat(10);
  t.after(()=>{if(old===undefined)delete process.env.APP_SESSION_SECRET;else process.env.APP_SESSION_SECRET=old;});
  const {db,state,sessions}=fakeStorage();
  const save=input=>recordPerformance(owner,input,db,async d=>series(d));
  await save(tick(first,'09:32'));
  const decision={verdict:'avoid',applied:true,at:marketTime(first,10,30).replace('00.000Z','25.000Z'),
    reason:'sensitive rationale',model:'test',canceled:0};
  await save(tick(first,'10:30',decision));
  await save(tick(first,'16:00'));
  const end=sessions.get(first);
  assert.equal(end.point.incomplete,true);
  assert.equal(end.point.impact,null);
  assert.equal(end.bars.length,390);
  assert(!JSON.stringify([state,end]).includes('sensitive rationale'));
  const history=await performanceHistory(owner,db);
  assert.equal(history.details[0].decision.reason,decision.reason);
  assert.equal((await performanceDay('other',first,db)).detail.decision.reason,'');
  await save(tick(second,'09:32'));
  const after=await performanceDay(owner,first,db);
  assert.equal(after.detail.incomplete,false);
  assert(after.detail.impact<0);
  assert(after.detail.shares.rules>after.detail.shares.ai);
  assert.equal(after.detail.decision.reason,decision.reason);
  const next=await performanceDay(owner,second,db);
  assert.deepEqual(next.detail.shares,after.detail.shares);
  assert.equal(next.detail.orders.filter(o=>o.kind==='core').length,0);
  assert.equal((await performanceHistory(owner,db)).attribution.missed,1);
  assert.equal(await save(tick(first,'12:00')),'duplicate');
  assert.equal(state.revision,4);
});
test('one delayed or missing feed does not erase a known stock split',async()=>{
  const {db,state,sessions}=fakeStorage();
  const save=input=>recordPerformance(owner,input,db,async d=>series(d));
  await save(tick(first,'09:32'));
  await save(tick(first,'10:00'));
  const split=tick(second,'16:00');
  split.tqqq.splits=[{ratio:2,at:marketTime(second,0)}];
  await save(split);
  assert.equal(sessions.get(second).detail.shares.hold,198);
  await save({...tick('2026-12-16','09:32'),tqqq:undefined});
  assert.equal(state.state.frame.splits.length,1);
  assert.equal(sessions.get('2026-12-16').detail.shares.hold,198);
});

test('snapshot and original accounts coexist, never reseed, and carry the last mark across a split and a missing feed',async()=>{
  const original=fakeStorage(),snapshot=fakeStorage();
  const firstTick=tick(first,'10:00');
  firstTick.tqqq.dailySource='Schwab';
  firstTick.slot='m-10:00';
  const at=new Date(firstTick.observed).toISOString();
  const seed={at,price:100,shares:10,cash:250,entries:[
    {kind:'buy',at:marketTime('2026-12-11',11),id:'sensitive',shares:10,price:95,fee:1,note:''},
  ]};
  const satellite={positions:[{symbol:'OTHER',price:75,shares:2,at}],value:150};
  const bars=async d=>series(d);
  const read=()=>performanceHistory('snapshot',snapshot.db);
  const save=(input,getSeed=async()=>assert.fail('snapshot requested twice'))=>
    recordPerformance('snapshot',input,snapshot.db,bars,getSeed);
  assert.equal(await save(firstTick,async()=>null),'waiting');
  assert.equal(await save(firstTick,async()=>({...seed,at:marketTime(first,11)})),'waiting');
  assert.equal(snapshot.state.revision,0);
  await recordPerformance(owner,firstTick,original.db,bars);
  assert.equal(await save({...firstTick,satellite},async()=>seed),'saved');
  assert.equal((await performanceHistory(owner,original.db)).initial,10000);
  assert.equal((await read()).initial,1250);
  assert.equal((await read()).metrics.hold.returnPct,0);
  assert.equal((await read()).metrics.rules.trades,0);
  assert.equal((await read()).details[0].cash.hold,250);
  assert.equal((await read()).details[0].shares.hold,10);
  assert.deepEqual((await read()).points[0].satellite,satellite);
  assert.ok(!JSON.stringify(snapshot.state).includes('sensitive'));
  assert.equal(await save(firstTick),'duplicate');
  await save({...tick(first,'10:03'),slot:'m-10:03'});
  assert.match((await read()).details[0].note,/其他持仓报价过期/);
  assert.equal((await read()).points[0].lab.incomplete,true);
  const split=tick(second,'09:32');
  split.tqqq={...split.tqqq,dailySource:'Schwab',price:50,splits:[{ratio:2,at:marketTime(second,0)}]};
  await save(split);
  const history=await read();
  assert.equal(history.initial,1250);
  assert.equal(history.points.length,2);
  assert.equal(history.metrics.hold.returnPct,0);
  assert.equal(history.metrics.hold.trades,0);
  assert.equal(history.details[0].shares.hold,20);
  assert.equal(history.points[1].lab.book.passive.shares,20);
  assert.equal(history.points[1].lab.initial,1250);
  assert.deepEqual(history.points[1].satellite,satellite);
  assert.equal(history.points[1].incomplete,true);
  const recovered=tick(second,'09:33');
  recovered.tqqq={...split.tqqq,at:recovered.tqqq.at,price:49};
  recovered.satellite={value:160,positions:[{...satellite.positions[0],price:80,at:recovered.tqqq.at}]};
  assert.equal(await save(recovered),'saved');
  const current=await read();
  assert.equal(current.details[0].incomplete,false);
  assert.equal(current.points[1].lab.incomplete,false);
  assert.equal(current.metrics.hold.returnPct,100*(1230/1250-1));
  assert.equal(current.metrics.hold.drawdownPct,current.metrics.hold.returnPct);
  assert.equal(summarizePerformance(current,1400).metrics.hold.returnPct,100*(1230/1400-1));
  assert.equal(original.state.revision,1);
});
