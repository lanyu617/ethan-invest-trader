import test from 'node:test';
import assert from 'node:assert/strict';
import { closedDays, signal, step, labKeys, labStats, replay } from '../src/ai/strategy-lab.ts';
import { isTradingDay, nextDay } from '../src/ai/market-session.ts';
import { marketTime } from '../src/ai/market-clock.mjs';

const rows=[];
for(let day='2026-12-11';rows.length<302;day=nextDay(day,-1)) {
  if(!isTradingDay(day)) continue;
  const n=rows.length, open=90-n*.08+5*Math.sin(n*.17);
  rows.unshift({day,open,close:open+Math.cos(n)});
}
const window=rows.slice(0,50).map(r=>({...r,close:100}));
const day=rows[50].day;
test('signals use the previous close, distinct trend, breakout, drawdown and volatility rules',()=>{
  const run=close=>signal([...window.slice(0,-1),{...window.at(-1),close}],day).targets;
  assert.deepEqual(run(101),{passive:100,trend:100,breakout:100,dip:0,volatility:90,recovery:90});
  assert.deepEqual([95,90,85].map(p=>run(p).dip),[30,60,90]);
  assert.equal(signal(window.map((b,i)=>({...b,close:i%2?110:90})),day).targets.volatility,30);
  assert.equal(signal(window,rows[51].day),null);
  const first=step(day,undefined,signal([...window.slice(0,-1),{...window.at(-1),close:101}],day),100,100,true,false);
  assert.equal(signal(window,day,first.book).targets.breakout,100);
});
test('replay is cash funded, charges costs on each side and never uses a future close to size positions',()=>{
  const series=replay(rows,252);
  assert.equal(series.length,252);
  for(const p of series) for(const k of labKeys){
    assert.ok(p.book[k].cash>=0 && Number.isSafeInteger(p.book[k].shares) && p.book[k].shares>=0);
    assert.ok(p.equity[k]>0);
  }
  assert.equal(labStats(series).passive.trades,1);
  const changed=replay([...rows.slice(0,-1),{...rows.at(-1),close:15}],252);
  assert.deepEqual(changed.at(-1).book,series.at(-1).book);
  assert.deepEqual(changed.slice(0,-1),series.slice(0,-1));
  const buy=step(day,undefined,signal(window,day),100,100,true,false);
  assert.equal(buy.book.passive.cash,90.1);
  assert.equal(buy.equity.passive,9990.1);
  const sold=step(day,buy.book,{targets:Object.fromEntries(labKeys.map(k=>[k,0]))},100,100,true,false);
  assert.equal(sold.equity.passive,9980.2);
  const split=step(day,buy.book,null,null,50,true,true,2);
  assert.deepEqual(split.equity,buy.equity);
});
test('skip unfinished and broken history, never fabricate missing days',()=>{
  const bars=rows.map(r=>({...r,at:marketTime(r.day,16)}));
  const now=Date.parse(bars.at(-1).at);
  assert.deepEqual(closedDays(bars,now-1),rows.slice(0,-1));
  const short=closedDays([...bars.slice(0,-25),...bars.slice(-24)],now);
  assert.equal(short.length,24);
  assert.deepEqual(replay(short,21),[]);
});
