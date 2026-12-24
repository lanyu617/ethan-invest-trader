import assert from 'node:assert/strict';
import test from 'node:test';
import { marketTime } from '../src/ai/market-clock.mjs';
import { recordDerivatives, derivativeDay, derivativeHistory } from '../src/server/derivative-performance.ts';
import { runWatch } from '../src/server/market-watch.ts';

function scenario(){
  let saved={state:null,revision:0},conflict=true,now;
  const sessions=new Map(),queries=[];
  const db=async (op,p)=>{
    if(op==='read') return structuredClone(saved);
    if(op==='save'){
      if(conflict){conflict=false;return false;}
      assert.equal(p.revision,saved.revision);
      for(const d of p.days) sessions.set(d.day,structuredClone(d));
      saved={revision:p.revision+1,state:structuredClone(p.state)};
      return true;
    }
    if(op==='detail') return sessions.get(p.day);
    if(op==='history') return {points:[...sessions.values()].map(d=>d.point),
      details:[...sessions.values()].reverse().map(d=>d.detail)};
    throw Error(op);
  };
  const at=()=>new Date(now-15*60000).toISOString();
  const source={now:()=>now,option:async input=>{
    queries.push(input);
    const put=input.right==='put';
    return {kind:'option',expiry:'2026-12-15',symbol:put?'QQQ261215P00635000':'QQQ261215C00635000',
      right:input.right,strike:635,at:at(),last:input.held?(put?2:6.75):4};
  },future:async input=>{
    queries.push(input);
    return {kind:'future',expiry:'2027-03-19',symbol:'MNQH27.CME',at:at(),price:input.held?26160:26000};
  }};
  const run=(slot,price=600,day='2026-12-14',settings={})=>{
    now=Date.parse(marketTime(day,...slot.split(':').map(Number)))+3000;
    return recordDerivatives('test',{day,slot,qqq:{price,at:new Date(now-2000).toISOString(),ignored:'private'},...settings},db,source);
  };
  return {db,source,queries,run};
}

test('minute checks keep watching the opposite contract after both primary positions exit',async()=>{
  const {db,source,run}=scenario();
  const check=slot=>run(slot,undefined,undefined,{minute:true,qqq:null});
  const options=source.option,futures=source.future;
  let calls=0;
  source.option=async input=>{
    calls++;
    const q=await options(input);
    const bid=input.right==='call'?6.5:calls===4?4:2;
    return input.held?{...q,last:undefined,bid,ask:8,at:new Date(input.now-1000).toISOString()}:q;
  };
  source.future=async input=>({...await futures(input),at:new Date(input.now-1000).toISOString()});
  assert.equal(await check('09:31'),'idle');
  await run('09:32',630); await run('10:00',635);
  assert.equal(await check('10:30'),'idle');
  assert.equal(calls,0);
  await run('10:30');
  assert.equal(await check('10:31'),'saved');
  assert.equal(await check('10:31'),'duplicate');
  const current=(await db('read')).state;
  assert.equal(current.latest.option.fills[1].price,6.5);
  assert(!current.latest.option.incomplete && !current.latest.future.incomplete);
  assert(!current.latest.option.position && !current.latest.future.position && current.opposite.option.position);
  assert.equal(await check('10:32'),'saved');
  assert.equal(await check('10:33'),'idle');
  const saved=(await db('read')).state;
  assert(saved.latest.paired.option && saved.latest.paired.future);
  assert.equal(saved.latest.future.fills.length,2);
  assert.equal(saved.ticks.at(-1).qqq,null);
  assert.equal(calls,5);
});

test('an afternoon snapshot records only cash and the next day cannot draw on reserved shares',async()=>{
  const {db,run,queries}=scenario();
  const seed={initialCash:237.97};
  assert.equal(await run('09:33',undefined,'2026-12-11',{...seed,minute:true}),'idle');
  assert.equal(await run('13:27',undefined,'2026-12-11',{...seed,minute:true}),'saved');
  assert.equal(await run('13:28',undefined,'2026-12-11',{...seed,minute:true}),'idle');
  const first=await derivativeHistory('test',db,seed.initialCash);
  assert(first.details[0].waitingForOpen);
  assert.equal(first.metrics.future.returnPct,0);
  assert.equal(first.metrics.option.equity,237.97);
  assert.equal(queries.length,0);
  assert.equal(await run('16:00',undefined,'2026-12-11'),'saved');
  assert.equal(await run('16:00',undefined,'2026-12-11',{...seed,minute:true}),'duplicate');
  await run('09:32',630); await run('10:00',635); await run('10:30',660);
  const next=await derivativeHistory('test',db,seed.initialCash);
  assert(!next.details[0].waitingForOpen);
  assert.equal(next.details[0].option.cash,237.97);
  assert.equal(next.metrics.future.equity,237.97);
  assert.equal(next.metrics.future.trades,0);
  assert.equal(next.metrics.option.trades,0);
  assert.match(next.details[0].future.note,/保证金不足/);
});

test('delayed prints cannot masquerade as minute exits or healthy observations',async()=>{
  const {db,run}=scenario();
  await run('09:32',630); await run('10:00',635); await run('10:30');
  assert.equal(await run('10:31',undefined,undefined,{minute:true,qqq:null}),'partial');
  const {latest}=(await db('read')).state;
  assert(latest.option.position && latest.future.position && latest.option.incomplete && latest.future.incomplete);
});
test('opening reserve caps both trend and reversal trades without reducing equity',async()=>{
  const {db,run}=scenario();
  await run('09:32',630); await run('10:00',635);
  assert.equal(await run('10:30',undefined,undefined,{reserve:9762.03}),'saved');
  const {latest,opposite}=(await db('read')).state;
  for(const s of [latest,opposite]){
    assert.equal(s.option.equity,10000);
    assert.equal(s.future.cash,10000);
    assert(!s.option.position && !s.future.position);
    assert.match(s.option.note,/预算/);
    assert.match(s.future.note,/保证金不足/);
  }
});

test('a separate revisioned checkpoint locks the signal strike, retains fills and survives a retry',async()=>{
  const {db,queries,run}=scenario();
  assert.equal((await derivativeHistory('test',db)).metrics.future.equity,10000);
  assert.equal(await run('16:00',600,'2026-12-11'),'waiting');
  assert.equal(await run('09:32',630),'saved');
  await run('10:00',635);
  assert.equal(queries.length,0);
  await run('10:30',660);
  assert.equal(queries[0].spot,635);
  assert.equal(await run('10:30',655),'duplicate');
  assert.equal(await run('10:00',600),'duplicate');
  await run('11:00',665);
  assert.equal(queries[2].right,'put');
  assert.equal(queries[3].held.symbol,'QQQ261215C00635000');
  assert.equal(queries[4].held.symbol,'MNQH27.CME');
  assert.equal(queries[5].held.symbol,'QQQ261215P00635000');
  await run('16:00');
  await run('09:32',600,'2026-12-15');
  assert.equal(queries.length,6);
  const {points,details,metrics}=await derivativeHistory('test',db);
  assert.equal(points.length,2);
  assert.equal(points[0].closed,true);
  assert.deepEqual(points[0].paired,{option:{trend:261.7,reversal:-211.3},future:{trend:316,reversal:-324}});
  assert.equal(points[1].paired,undefined);
  assert.equal(metrics.future.equity,10316);
  assert.equal(metrics.option.equity,10261.7);
  assert.equal(metrics.option.trades,2);
  assert.equal(metrics.future.gaps,0);
  assert.equal(details[0].option.fills.length,0);
  const {bars,detail}=await derivativeDay('test','2026-12-14',db);
  assert.equal(bars.length,5);
  assert.doesNotMatch(JSON.stringify(bars),/private/);
  assert.deepEqual(detail,details[1]);
});

test('a missing option quote, partial session or lost close cannot erase a futures fill',async()=>{
  const {db,source,run}=scenario();
  source.option=async()=>{throw Error('no contract');};
  await run('09:32',630); await run('10:00',635); await run('10:30'); await run('11:00');
  const partial=await derivativeHistory('test',db);
  assert.equal(partial.metrics.future.trades,2);
  assert.equal(partial.metrics.future.gaps,0);
  assert.equal(partial.metrics.option.trades,0);
  assert.equal(partial.metrics.option.gaps,1);
  assert.equal(partial.points[0].paired.option,undefined);
  await run('09:32',600,'2026-12-15');
  const marked=await derivativeHistory('test',db);
  assert.equal(marked.points[0].closed,false);
  assert.equal(marked.metrics.future.gaps,1);
  assert.equal(marked.metrics.future.equity,10316);
});

test('scheduled experiments receive only public quotes and never block the three original accounts or push',async()=>{
  const day='2026-12-14',now=Date.parse(day+'T15:00:02Z');
  const quote={at:new Date(now).toISOString(),price:635};
  const events=[];
  const watch={
    now:()=>now,scan:async()=>({quote:{...quote,marks:[],splits:[]},qqq:{...quote,bars:['noise']},masked:true,
      data:{dayPlan:{day,expiresAt:new Date(now+60000).toISOString()}}}),
    work:async(op,payload)=>{
      if(op==='claim')return {slot:day+' 10:00'};
      if(op==='record')return [{}];
      if(op==='done')events.push(payload);
    },
    send:async()=>{events.push('sent');return 'sent';},
    track:async()=>'saved',
    derivatives:async tick=>{events.push(tick);throw Error('outage');},
  };
  assert.equal(await runWatch(watch),200);
  assert.deepEqual(events[0],{day,slot:'10:00',qqq:quote});
  assert.equal(events[1],'sent');
  assert.equal(events[2].paper,'saved');
  assert.equal(events[2].derivatives,'failed');
  await runWatch({...watch,work:async op=>op==='claim'?{slot:'probe-1'}:true});
  assert.equal(events.length,3);
});
