import test from 'node:test';
import assert from 'node:assert/strict';
import {marketTime} from '../src/ai/market-clock.mjs';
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
