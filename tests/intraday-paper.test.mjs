import test from 'node:test';
import assert from 'node:assert/strict';
import {marketTime} from '../src/ai/market-clock.mjs';
import {minuteSlot} from '../src/ai/derivative-clock.ts';
import {stepShort,universe} from '../src/ai/intraday-paper.ts';
import {recordShort} from '../src/server/short-performance.ts';
import {minuteReference} from '../src/server/derivative-performance.ts';
import {evaluateDecisions} from '../src/server/performance.ts';
import {marketPeriods,signal,step} from '../src/ai/strategy-lab.ts';
const day='2026-12-21';
function tick(slot,stock=102,index=100.6,option=2){
  const now=Date.parse(marketTime(day,...slot.split(':').map(Number)))+10000;
  const book=mid=>({bid:mid-.01,ask:mid+.01,at:now-1000});
  const quotes=Object.fromEntries(universe.map(s=>[s,book(s==='NVDA'?stock:s==='QQQ'?index:s==='SPY'?(100+index)/2:100)]));
  quotes.QQQ261222C00101000=book(option);
  return {day,slot,now,quotes};
}
const open=()=>stepShort(null,tick('09:32',100,100));
const chosen=()=>stepShort(open(),tick('10:00'));
const entered=()=>stepShort(chosen(),tick('10:30'));
test('minute checks cover the real trading minute, including alert retries, half days and DST',()=>{
  const at=(day,h,m)=>minuteSlot(Date.parse(marketTime(day,h,m))+59999);
  assert.equal(at(day,9,29),null);
  assert.equal(at(day,9,30).key,'09:30');
  assert.equal(at(day,10,31).key,'10:31');
  assert(at(day,16,0).close);
  assert.equal(at(day,16,1),null);
  assert(at('2026-11-27',13,0).close);
  assert.equal(at('2026-11-27',13,1),null);
  assert.equal(at('2026-12-25',10,31),null);
  assert.equal(minuteSlot(Date.parse('2026-06-10T14:31:00Z')).key,'10:31');
});
test('minute exits use current bids despite wide spreads, reject stale books and never open positions',()=>{
  assert.equal(stepShort(chosen(),{...tick('10:30'),minute:true}).stock.fills.length,0);
  const t={...tick('10:31',107,102,1.1),minute:true};
  t.quotes.NVDA.ask=112;
  t.quotes.QQQ261222C00101000.ask=2.1;
  assert.equal(stepShort(entered(),{...t,slot:'10:32'}),null);
  const closed=stepShort(entered(),t);
  assert.equal(closed.stock.fills[1].price,106.99);
  assert.equal(closed.stock.note,'止盈');
  assert.equal(closed.option.note,'止损');
  assert.equal(closed.option.fills[1].price,1.09);
  assert(!closed.stock.gap && !closed.option.gap);
  assert.equal(stepShort(closed,t),null);
  const noon={...tick('12:00'),minute:true};
  noon.quotes.NVDA.at-=100000;
  delete noon.quotes.QQQ261222C00101000;
  const pending=stepShort(entered(),noon);
  assert(pending.stock.holding && pending.option.holding);
  const late=stepShort(pending,{...tick('12:01'),minute:true});
  assert.equal(late.stock.note,'定时退出');
  assert.equal(late.option.note,'定时退出');
  assert(late.stock.gap && late.option.gap);
});
test('cash seed limits size, tolerates a midday start and cannot reset an existing account',()=>{
  const start=stepShort(null,{...tick('09:32',100,100),initialCash:237.97});
  const bought=stepShort(stepShort(start,tick('10:00')),{...tick('10:30'),initialCash:10000});
  assert.equal(bought.stock.holding.units,1);
  assert.equal(bought.option.fills.length,0);
  assert.equal(bought.option.equity,237.97);
  assert.equal(entered().stock.holding.units,78);
  const midday=stepShort(null,{...tick('12:00'),initialCash:0});
  assert(midday.waitingForOpen && !midday.stock.gap);
  assert.equal(midday.option.equity,0);
  const close=stepShort(midday,tick('16:00'));
  assert.match(close.option.note,/下一交易日/);
  assert.equal(stepShort(null,{...tick('09:32'),initialCash:-1}),null);
});
test('unsettled proceeds stay in both balances but cannot finance new stock or option exposure',async()=>{
  let state={latest:chosen(),ticks:[]};
  const db=async(op,p)=>{
    if(op==='read')return {revision:1,state};
    state=p.state;return true;
  };
  const entry=tick('10:30');
  assert.equal(await recordShort('snapshot',{day,slot:entry.slot,reserve:9762.03},db,
    {now:()=>entry.now,sample:async()=>entry.quotes}),'saved');
  assert.equal(state.latest.stock.holding.units,1);
  assert.equal(state.latest.stock.cash,9897.89);
  assert.equal(state.latest.option.fills.length,0);
  assert.equal(state.latest.option.equity,10000);
  const blocked=stepShort(chosen(),{...entry,reserve:11000});
  assert.equal(blocked.stock.fills.length,0);
  assert.equal(blocked.stock.cash,10000);
  assert.equal(stepShort(chosen(),{...entry,reserve:-1}),null);
});
test('minute runner stays idle while flat and retries a revision race without duplicating a sale',async()=>{
  let state={latest:chosen(),ticks:[]},revision=1,fetches=0;
  const db=async(op,v)=>{
    if(op==='read')return {state,revision};
    assert.equal(v.revision,revision++);
    state=v.state;
    return false; // Simulate an identical concurrent save winning the race.
  };
  const check=t=>recordShort('fixture',{day,slot:t.slot,minute:true},db,
    {now:()=>t.now,sample:async()=>{fetches++;return t.quotes;}});
  assert.equal(await check(tick('10:30')),'idle');
  state.latest=entered();
  assert.equal(await check(tick('10:31',107,101,1.2)),'duplicate');
  assert.equal(await check(tick('10:32')),'idle');
  assert.equal(fetches,1);
  assert.equal(state.latest.stock.fills.length,2);
  assert.equal(state.ticks.length,1);
});
test('first afternoon minute persists a snapshot once, without probing for an entry',async()=>{
  let state=null,revision=0,reads=0;
  const db=async(op,v)=>{
    if(op==='read')return {state,revision};
    assert.equal(v.revision,revision++);
    state=v.state; return true;
  };
  const check=slot=>recordShort('fixture',{day,slot,minute:true,initialCash:237.97},db,
    {now:()=>tick(slot).now,sample:async()=>{reads++;return {};}});
  assert.equal(await check('09:35'),'idle');
  assert.equal(await check('11:59'),'saved');
  assert.equal(await check('12:00'),'idle');
  assert.equal(reads,0);
  assert.equal(state.latest.stock.equity,237.97);
  assert.equal(state.latest.option.cash,237.97);
  assert.equal(state.ticks.length,1);
  for(const slot of ['12:00','16:00']){
    const run=()=>recordShort('fixture',{day,slot,initialCash:10000},db,
      {now:()=>tick(slot).now,sample:async()=>{reads++;return {};}});
    assert.equal(await run(),'saved');
    assert.equal(await check(slot),'duplicate');
    assert.equal(await run(),'duplicate');
  }
  assert.equal(state.latest.stock.equity,237.97);
  assert.equal(state.ticks.length,3);
  assert.equal(reads,0);
});
test('separate cash accounts lock the signal and trade on the next snapshot at ask, exit at bid net of costs',()=>{
  const s=chosen();
  assert.equal(s.stock.signal.symbol,'NVDA');
  assert.equal(s.option.signal.symbol,'QQQ261222C00101000');
  assert.equal(s.stock.fills.length,0);
  assert.equal(stepShort(s,tick('10:00')),null);
  const buy=entered();
  assert.equal(buy.stock.holding.units,78);
  assert.equal(buy.option.cash,9798.35);
  assert.equal(buy.option.fills[0].price,2.01);
  const exit=stepShort(buy,tick('11:00',107,102,1.2));
  assert.equal(exit.stock.note,'止盈');
  assert.equal(exit.option.note,'止损');
  assert.equal(exit.option.cash,9916.7);
  assert.equal(exit.option.fills[1].pnl,-83.3);
  assert.equal(stepShort(exit,tick('12:00')).stock.fills.length,2);
  assert.equal(buy.stock.fills.length,1);
});
test('missing, stale, wide and expensive quotes do not create fills',()=>{
  const t=tick('10:00');
  delete t.quotes.META;
  assert.ok(stepShort(open(),t).stock.gap);
  const entry=tick('10:30',100,100.5,9);
  assert.equal(stepShort(chosen(),entry).option.fills.length,0);
  assert.equal(stepShort(chosen(),entry).stock.fills.length,0);
  const q=tick('10:30');
  q.quotes.NVDA.at-=95000;
  q.quotes.QQQ261222C00101000.ask=3;
  const skipped=stepShort(chosen(),q);
  assert.ok(skipped.stock.gap && skipped.option.gap);
  const missed=tick('12:00');
  delete missed.quotes.NVDA;
  const pending=stepShort(entered(),missed);
  assert.ok(pending.stock.gap && pending.stock.holding);
  assert.equal(pending.option.note,'定时退出');
  assert.equal(stepShort(pending,tick('12:30')).stock.fills.length,2);
});
test('weak indices select put, divergent indices skip, and no anchor skips signals',()=>{
  const t=tick('10:00',102,99);
  assert.equal(stepShort(open(),t).option.signal.symbol,'QQQ261222P00099000');
  t.quotes.SPY=tick('10:00').quotes.SPY;
  assert.equal(stepShort(open(),t).option.signal,undefined);
  assert.ok(stepShort(null,t).stock.gap);
});
test('persisted slot retries never duplicate buys',async()=>{
  let state=null,revision=0;
  const db=async(op,v)=>{
    if(op==='read')return {state,revision};
    assert.equal(v.revision,revision++);
    state=v.state;return true;
  };
  for(const t of [tick('09:32',100,100),tick('10:00'),tick('10:30')]){
    const run=()=>recordShort('fixture',{day,slot:t.slot},db,{now:()=>t.now,sample:async()=>t.quotes});
    assert.equal(await run(),'saved');
    assert.equal(await run(),'duplicate');
  }
  assert.equal(state.latest.stock.fills.length,1);
  assert.equal(state.ticks.length,3);
});
test('QQQ fallback accepts only the latest fully completed, traded minute',async()=>{
  const t=tick('10:00');
  const input={day,slot:t.slot,qqq:null};
  const bar={at:marketTime(day,9,59),close:101,volume:10};
  assert.equal((await minuteReference(input,t.now,async()=>[bar])).price,101);
  for(const patch of [{volume:0},{at:marketTime(day,10)},{at:marketTime(day,9,58)}])
    assert.equal(await minuteReference(input,t.now,async()=>[{...bar,...patch}]),null);
  assert.equal(await minuteReference(input,t.now,async()=>{throw Error()}),null);
});
test('AI assessment respects costs, splits, missing prices and 1/3/5 trading day horizons',()=>{
  const points=['14','15','16','17','18','21'].map((d,i)=>({day:'2026-12-'+d,closed:true,price:24,splitRatio:i===1?2:1}));
  Object.assign(points[0],{reviewed:true,deferred:true,impact:1,reviewCostMicros:300000,canceledFills:{count:2,shares:4,basis:200.2}});
  points[1].reviewed=true;
  const run=()=>evaluateDecisions({points,details:[]},10);
  assert.deepEqual(run().horizons.map(h=>h.impact),[8.2,8.2,8.2]);
  assert.equal(run().net,9.7);
  assert.equal(run().missing,1);
  points[2].incomplete=true;
  assert.deepEqual(run().horizons.map(h=>h.samples),[1,0,0]);
});
test('historical regimes are disjoint, use previous closing balances and isolate rebounds',()=>{
  const points=Array.from({length:42},(_,i)=>({closed:true,equity:{passive:i<21?11000:i===21?9000:10900,recovery:i<21?10500:10500}}));
  const periods=marketPeriods(points,'recovery');
  assert.deepEqual(periods.map(p=>p.n),[1,1,0,0]);
  assert.equal(periods[0].strategy,0);
  assert.equal(Math.round(periods[1].strategy),5);
});
test('volatility capped recovery accepts legacy books and scales back in after a rebound',()=>{
  const rows=Array.from({length:50},(_,i)=>({day:'2026-12-18',close:i<45?100:90}));
  const prior=signal(rows,day);
  const book=step(day,undefined,prior,90,90,true,false).book;
  delete book.recovery;
  assert.equal(signal(rows,day,book).targets.recovery,30);
  rows[49].close=94;
  assert.equal(signal(rows,day,book).targets.recovery,60);
  rows[49].close=101;
  assert.equal(signal(rows,day,{...book,recovery:{target:10}}).targets.recovery,40);
});
