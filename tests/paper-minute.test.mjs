import test from 'node:test';
import assert from 'node:assert/strict';
import { captureOrigin, readOrigin, ensureOrigin, satelliteMark } from '../src/server/paper-origin.ts';
import { snapshotOwner, protectedStore } from '../src/server/paper-storage.ts';
import { portfolioReport, portfolioDetail } from '../src/server/paper-report.ts';
import { runPaperMinute, scheduledPaper } from '../src/server/paper-minute.ts';
import { recordPerformance, performanceHistory } from '../src/server/performance.ts';
import { recordShort, shortHistory } from '../src/server/short-performance.ts';
import { recordDerivatives, derivativeHistory } from '../src/server/derivative-performance.ts';
import { marketTime, earlyClose } from '../src/ai/market-clock.mjs';
import { nextDay, isTradingDay } from '../src/ai/market-session.ts';
import { labStats } from '../src/ai/strategy-lab.ts';

process.env.APP_SESSION_SECRET='simulation-unit-test-only'.repeat(3);
const day='2026-12-24',now=Date.parse(marketTime(day,11,41))+6000;
const at=new Date(now).toISOString();
const quote=price=>({price,at,realtime:true});
const prices={QQQ:quote(100),TQQQ:quote(50),ABC:quote(125)};
const account={type:'CASH',cash:250,available:5000,orders:[],positions:[
  {symbol:'TQQQ',long:10,short:0},{symbol:'ABC',long:2,short:0}],
  history:{entries:[{id:'secret-broker-key',at:'2026-12-10T16:10:00Z',kind:'buy',symbol:'TQQQ',price:51,
    fee:0,shares:10,note:'private-account-note'}]}};
const view={status:'connected',snapshot:{at:now-60000,accounts:[account]}};
const source=captureOrigin(view,prices,now);
const owner='example',imported=snapshotOwner(owner);

function memory(){
  let row={revision:0,state:null},days=[];
  return async(op,p)=>{
    if(op==='read')return row;
    if(op==='save'){
      if(p.revision!==row.revision)return false;
      row={state:p.state,revision:row.revision+1};
      if(p.days.length)days=p.days;
      return true;
    }
    if(op==='history')return {details:days.map(d=>d.detail),points:days.map(d=>d.point)};
    if(op==='detail')return days.find(d=>d.day===p.day)??null;
    throw Error('unexpected RPC');
  };
}

test('capture all reconciled holdings at current prices, reject partial and stale snapshots',()=>{
  assert.equal(source.origin.initial,1000);
  assert.equal(source.origin.cash,250);
  assert.equal(source.origin.other[0].symbol,'ABC');
  assert.doesNotMatch(JSON.stringify(source),/secret-broker|private-account/);
  for(const invalid of [{warning:'stale'},{snapshot:{at:now-13*60000,accounts:[account]}},
    {snapshot:{at:now,accounts:[account,account]}}, {status:'login'}]){
    assert.equal(captureOrigin({...view,...invalid},prices,now),null);
  }
  for(const invalid of [{ABC:null},{TQQQ:{...quote(10),realtime:false}},{ABC:{...quote(10),at:'invalid'}}]){
    assert.equal(captureOrigin(view,{...prices,...invalid},now),null);
  }
  const open=Date.parse(marketTime(day,9,30));
  assert.equal(captureOrigin({...view,snapshot:{at:open-5000,accounts:[account]}},
    {TQQQ:{...quote(50),at:marketTime(day,9,30)},ABC:{...quote(125),at:marketTime(day,9,30)}},open+5000),null);
  const bell=Date.parse(marketTime(day,13));
  assert.equal(satelliteMark(source.origin.other,{ABC:{...quote(150),at:new Date(bell+1000).toISOString()}},bell+5000),undefined);
  const withAccount=a=>captureOrigin({...view,snapshot:{at:now,accounts:[{...account,...a}]}},prices,now);
  assert.equal(withAccount({mismatch:'unknown holdings'}),null);
  assert.equal(withAccount({cash:-1}),null);
  assert.equal(withAccount({available:100}).seed.pending,150);
  const sale={id:'sale',kind:'sell',symbol:'ABC',shares:1,price:70,fee:0,at:marketTime(day,11),note:''};
  assert.equal(withAccount({history:{entries:[...account.history.entries,sale]}}).seed.pending,70);
  assert.equal(withAccount({positions:[{symbol:'ABC',long:0,short:3}]}),null);
  assert.equal(captureOrigin(view,prices,Date.parse(marketTime(day,13,1))),null);
});

test('origin is insert-only under competing workers, encrypted and isolated by owner',async()=>{
  const db=memory(),secure=protectedStore(imported,db);
  const winner=await ensureOrigin(owner,source,secure);
  const second=await ensureOrigin(owner,{...source,origin:{initial:1}},secure);
  assert.deepEqual(winner,second);
  const stored=await db('read');
  assert.equal(stored.revision,1);
  assert.deepEqual(Object.keys(stored.state).sort(),['day','sealed']);
  // Check JSON keys and values, since the encoded ciphertext can contain e.g. ABC.
  assert.doesNotMatch(JSON.stringify(stored),/"(?:ABC|cash|other|initial)"/);
  await assert.rejects(readOrigin(owner,protectedStore(snapshotOwner('another'),db)));
  assert.equal(protectedStore(owner,db),db);
});

test('one feed and candle read for two books, encrypted history, day audit and marked capital for every strategy',async()=>{
  const stores=new Map(),raw=new Map();
  function storage(id){
    if(!stores.has(id)){
      const rpc=memory();
      raw.set(id,rpc);stores.set(id,protectedStore(id,rpc));
    }
    return stores.get(id);
  }
  let reads=0,feeds=0,origin=null;
  const candles=[];
  for(let d=nextDay(day,-1);candles.length<65;d=nextDay(d,-1)){
    if(isTradingDay(d))candles.unshift({at:marketTime(d,earlyClose(d)?13:16),open:50,high:51,low:49,close:50,volume:1000});
  }
  const deps={now:()=>now,readOrigin:async()=>origin,ensureOrigin:async(_,r)=>origin=r,
    feed:async symbols=>{
      feeds++;
      if(feeds>1)assert.deepEqual(symbols,['ABC']);
      return {prices,daily:async()=>candles,minutes:async()=>{reads++;return [];},view};
    },
    paper:(id,t,_,read,seed)=>recordPerformance(id,t,storage(id),read,seed),
    derivatives:(id,input)=>recordDerivatives(id,input,storage('derivatives-v1:'+id),{now:()=>now}),
    short:(id,input)=>recordShort(id,input,storage('intraday-v1:'+id),{now:()=>now}),
  };
  assert.deepEqual(await runPaperMinute(owner,Date.parse(marketTime(day,13,1)),deps),{skipped:true});
  const result=await runPaperMinute(owner,now,deps);
  assert.equal(result.portfolio,'saved');
  assert.equal(result.portfolioShort,'saved');
  assert.equal(result.portfolioDerivatives,'saved');
  assert.equal(reads,1);
  assert.equal(feeds,1);
  assert.equal((await runPaperMinute(owner,now,deps)).portfolio,'duplicate');
  assert.equal((await performanceHistory(owner,storage(owner))).initial,10000);
  const base=await performanceHistory(imported,storage(imported));
  base.derivatives=await derivativeHistory(imported,storage('derivatives-v1:'+imported));
  base.short=await shortHistory(imported,storage('intraday-v1:'+imported));
  const data=portfolioReport(base,origin.origin);
  assert.equal(data.initial,1000);
  assert.equal(data.metrics.hold.equity,1000);
  assert.equal(data.metrics.rules.utilizationPct,75);
  assert.equal(data.metrics.ai.returnPct,0);
  assert.equal(data.derivatives.metrics.future.equity,1000);
  assert.equal(data.derivatives.details[0].option.cash,250);
  assert.equal(data.short.details[0].stock.equity,1000);
  assert.equal(data.short.details[0].option.cash,250);
  assert.equal(labStats([data.points[0].lab]).passive.gain,0);
  const audit=await storage(imported)('detail',{day});
  assert.deepEqual(portfolioDetail(audit.detail,origin.origin),data.details[0]);
  const encrypted=JSON.stringify(await raw.get(imported)('detail',{day}));
  assert.doesNotMatch(encrypted,/"cash"|"shares"|"equity"|"ABC"/);
  assert.deepEqual(audit.bars,[]);
  base.points[0].satellite=satelliteMark(origin.origin.other,{ABC:quote(150)},now);
  const changed=portfolioReport(base,origin.origin);
  assert.equal(changed.metrics.hold.equity,1050);
  assert.equal(changed.derivatives.metrics.option.equity,1050);
  assert.equal(changed.short.points[0].equity.option,1050);
  assert.equal(changed.short.details[0].stock.cash,250);
  assert.equal(changed.points[0].lab.equity.passive,1050);
});

test('scheduled slots share one AI verdict and seed, unavailable snapshot cannot reset either ledger',async()=>{
  const calls=[];
  let lookups=0;
  const deps={readOrigin:async()=>{lookups++;return source;},
    short:async(id,input)=>{calls.push([id,input]);return 'saved';},
    derivatives:async(id,input)=>{calls.push([id,input]);return 'saved';},
    paper:async(id,input,_,bars,seed)=>{calls.push([id,input,await seed?.()]);return 'saved';}};
  const schedule=scheduledPaper(owner,deps);
  const tick={day,observed:now,slot:'10:30',decision:{verdict:'observe'}};
  await Promise.all([schedule.track(tick),schedule.short({day,slot:'12:00'}),schedule.derivatives({day,slot:'12:00',qqq:null})]);
  assert.equal(lookups,1);
  assert.equal(calls.length,6);
  const seeded=calls.filter(([id])=>id===imported);
  assert.equal(seeded.filter(([,t])=>t.initialCash===250).length,2);
  assert.equal(seeded.find(([,t])=>t.decision)[2],source.seed);
  const bad={...deps,readOrigin:async()=>{throw Error('storage failure');}};
  assert.equal(await scheduledPaper(owner,bad).track(tick),'partial');
  assert.equal(calls.at(-1)[0],owner);
});
