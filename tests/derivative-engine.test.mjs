import assert from 'node:assert/strict';
import test from 'node:test';
import { marketTime } from '../src/ai/market-clock.mjs';
import { stepDerivatives as step } from '../src/ai/derivative-engine.ts';

const day='2026-12-15';
function tick(slot,changes={},d=day){
  const at=marketTime(d,...slot.split(':').map(Number));
  return {day:d,slot,now:Date.parse(at)+2000,qqq:{price:slot==='09:32'?600:603,at},
    option:{kind:'option',symbol:'QQQ261216C00603000',right:'call',expiry:'2026-12-16',strike:603,
      bid:3.9,ask:4,at},
    future:{kind:'future',symbol:'MNQH27.CME',expiry:'2027-03-19',price:24000,at},...changes};
}
const signal=(change=3)=>step(step(null,tick('09:32')),
  tick('10:00',{qqq:{at:marketTime(day,10),price:600+change}}));
const open=()=>step(signal(),tick('10:30'));
test('minute checks do not enter, ignore old books and retry the noon exit on the next minute',()=>{
  const watch=slot=>tick(slot,{minute:true,qqq:null});
  const reserved=step(signal(),watch('10:30'));
  assert.equal(reserved.option.position,null);
  assert.equal(reserved.future.position,null);
  const stale=watch('10:35');
  Object.assign(stale.option,{at:marketTime(day,10,32),bid:1});
  const pending=step(open(),stale);
  assert(pending.option.position && pending.option.incomplete);
  let current=open();
  for(let n=10*60+31;n<12*60;n++){
    const slot=Math.floor(n/60)+':'+String(n%60).padStart(2,'0');
    current=step(current,watch(slot));
  }
  assert(!current.option.incomplete && !current.future.incomplete);
  const noon=step(current,{...watch('12:00'),option:null});
  assert.equal(noon.future.fills[1].reason,'定时平仓');
  assert.equal(noon.future.incomplete,false);
  assert(noon.option.position);
  assert.equal(step(noon,tick('12:00')),noon);
  const retry=step(noon,watch('12:01'));
  assert.equal(retry.option.fills[1].reason,'定时平仓');
  assert.equal(retry.future.fills.length,2);
  assert(retry.option.incomplete);
});
function put(slot,bid,ask,price){
  const t=tick(slot);
  t.option={...t.option,right:'put',symbol:'QQQ261216P00597000',strike:597,bid,ask};
  t.future.price=price;
  return t;
}
function last(slot,price,at=marketTime(day,...slot.split(':').map(Number))){
  const t=tick(slot);
  delete t.option.bid;
  delete t.option.ask;
  return {...t,option:{...t.option,last:price,at}};
}

test('opening movement fixes direction at 10:00, independently of later QQQ or a retry',()=>{
  const prior=signal(2.1);
  assert.equal(prior.direction,'long');
  assert.equal(prior.option.fills.length,0);
  assert.equal(prior.future.position,null);
  const saved=structuredClone(prior);
  const s=step(prior,tick('10:30',{qqq:{at:marketTime(day,10,30),price:550}}));
  assert.deepEqual(prior,saved);
  assert.equal(s.direction,'long');
  assert.equal(s.option.position.quote.right,'call');
  assert.equal(s.option.position.entry,4);
  assert.equal(s.option.cash,9599.35);
  assert.equal(s.option.equity,9989.35);
  assert.equal(s.future.cash,9998.5);
  assert.equal(s.future.equity,9998);
  assert.equal(s.future.position.entry,24000.25);
  assert.equal(step(s,tick('10:30',{now:Date.parse(s.asOf)+3000,option:null})),s);
  assert.equal(step(s,tick('10:00')),s);
  assert.equal(step(s,tick('11:00',{now:Date.parse(marketTime(day,11,6))})),s);
  assert.equal(step(s,tick('11:00',{},'2026-12-14')),s);
});

test('bid take-profit and MNQ gap loss book observed prices, both fees and adverse ticks',()=>{
  const t=tick('11:00');
  Object.assign(t.option,{bid:6,ask:6.1});
  t.future.price=23880;
  const s=step(open(),t);
  assert.equal(s.option.fills[1].price,6);
  assert.equal(s.option.fills[1].pnl,198.7);
  assert.equal(s.option.equity,10198.7);
  assert.equal(s.future.fills[1].price,23879.75);
  assert.equal(s.future.fills[1].pnl,-244);
  assert.equal(s.future.equity,9756);
  assert.equal(s.future.position,null);
  assert.equal(s.option.position,null);
  const later=step(s,tick('12:00'));
  assert.deepEqual(later.option,s.option);
  assert.deepEqual(later.future,s.future);
});

test('a bearish signal buys one put and shorts one MNQ, with the right P&L signs',()=>{
  const s=step(signal(-2.1),put('10:30',3.9,4,24000));
  assert.equal(s.direction,'short');
  assert.equal(s.option.position.entry,4);
  assert.equal(s.option.cash,9599.35);
  assert.equal(s.future.position.entry,23999.75);
  const closed=step(s,put('11:00',2.8,3,23849.75));
  assert.equal(closed.option.fills[1].pnl,-121.3);
  assert.equal(closed.future.fills[1].pnl,296.5);
  assert.equal(closed.future.cash,10296.5);
  assert.equal(closed.future.position,null);
  assert.equal(closed.option.position,null);
});

test('delayed option prints use one-sided slippage rounded up and retain both timestamps',()=>{
  const at=marketTime(day,10,15);
  const s=step(signal(),last('10:30',5.25,at));
  assert.equal(s.option.position.entry,5.31);
  assert.equal(s.option.fills[0].quoteAt,at);
  assert.equal(s.option.fills[0].at,s.asOf);
  assert.equal(s.option.equity,9987.35);
  assert.equal(s.option.position.quote.last,5.25);
  assert.equal(s.option.position.quote.bid,undefined);
  const z=step(s,last('11:00',3.7));
  assert.equal(z.option.fills[1].price,3.65);
  assert.equal(z.option.fills[1].pnl,-167.3);
  assert.equal(z.option.cash,9832.7);
  assert.equal(z.future.position.entry,24000.25);
  const cheap=step(signal(),last('10:30',.69));
  assert.equal(cheap.option.position.entry,.74);
  assert.equal(cheap.option.equity,9989.35);
  // Neither a one-cent print nor a zero bid provides a usable exit.
  const low=step(cheap,last('11:00',.01));
  assert.equal(low.option.equity,low.option.cash);
  assert.equal(low.option.fills.length,1);
  const later=step(low,last('11:30',.08));
  assert.equal(later.option.fills[1].price,.03);
  assert.equal(later.option.fills[1].pnl,-72.3);
});

test('a quiet or missing signal never uses a subsequent quote to backfill a trade',()=>{
  const quiet=step(signal(2.09),tick('10:30'));
  assert.equal(quiet.direction,null);
  assert.equal(quiet.option.incomplete,false);
  assert.equal(quiet.option.position,null);
  for(const s of [
    step(null,tick('10:00')),
    step(null,tick('09:32',{qqq:{price:600,at:marketTime(day,9,29)}})),
    step(step(null,tick('09:32')),tick('10:00',{qqq:{price:610,at:marketTime(day,9,55)}})),
    step(step(null,tick('09:32')),tick('10:00',{qqq:{price:610,at:marketTime(day,10,1)}})),
    step(signal(),tick('11:00')),
  ]){
    const z=step(s,tick('11:30'));
    assert.equal(z.future.fills.length,0);
    assert.equal(z.option.fills.length,0);
    assert(z.option.incomplete && z.future.incomplete);
  }
});

test('isolated accounts skip unsuitable contracts, poor spreads and unaffordable exposure',()=>{
  const prior=signal();
  const t=tick('10:30');
  for(const change of [
    {ask:8,bid:7.9},{ask:4.5},{bid:0},{bid:4.1},{symbol:'QQQ261216P00603000'},
    {symbol:'QQQ261215C00603000',expiry:day},{symbol:'QQQ261221C00603000',expiry:'2026-12-21'},
    {at:marketTime(day,10,10)},{at:marketTime(day,10,31)},{at:prior.signalAt},
  ]){
    const s=step(prior,{...t,option:{...t.option,...change}});
    assert.equal(s.option.position,null);
    assert.equal(s.option.cash,10000);
    assert(s.future.position && !s.future.incomplete);
  }
  for(const change of [{price:24000.1},{price:NaN},{symbol:'MNQ=F'},{expiry:'2027-06-18'}]){
    const s=step(prior,{...t,future:{...t.future,...change}});
    assert.equal(s.future.position,null);
    assert(s.future.incomplete);
    assert(s.option.position);
  }
  prior.future.cash=5001;
  prior.option.cash=400;
  const s=step(prior,t);
  assert.equal(s.future.position,null);
  assert.equal(s.option.position,null);
  assert(!s.future.incomplete && !s.option.incomplete);
});

test('noon exit and a missing quote recovered at 12:30 never switch contracts',()=>{
  const s=step(step(open(),tick('11:00')),tick('11:30'));
  const noon=tick('12:00');
  Object.assign(noon.option,{strike:604,symbol:'QQQ261216C00604000'});
  const wait=step(s,noon);
  assert.equal(wait.future.fills[1].pnl,-4);
  assert.equal(wait.future.equity,9996);
  assert.equal(wait.future.incomplete,false);
  assert.equal(wait.option.position.quote.strike,603);
  assert.equal(wait.option.fills.length,1);
  assert(wait.option.incomplete);
  const late=step(wait,tick('12:30'));
  assert.equal(late.option.fills[1].pnl,-11.3);
  assert.equal(late.option.equity,9988.7);
  assert(late.option.incomplete);
  const done=step(late,tick('16:00'));
  assert(done.closed);
  const next=step(done,tick('09:32',{},'2026-12-16'));
  assert.equal(next.option.fills.length,0);
  assert.equal(next.future.fills.length,0);
  assert.equal(next.option.cash,9988.7);
  assert.equal(next.future.cash,9996);
  assert(!next.option.incomplete && !next.future.incomplete && !next.closed);
});

test('stale or zero exit bids cannot flatten a position, and an expired option remains unresolved',()=>{
  const s=open();
  const t=tick('11:00');
  t.option.bid=0;
  t.future.at=s.future.position.quote.at;
  const gaps=step(s,t);
  assert(gaps.option.incomplete && gaps.future.incomplete);
  assert.equal(gaps.option.equity,gaps.option.cash);
  assert.equal(gaps.option.fills.length,1);
  assert.equal(gaps.future.fills.length,1);
  const pending=step(gaps,last('16:00',.05));
  assert(pending.option.position && pending.closed);
  assert.equal(pending.option.equity,pending.option.cash);
  assert.equal(pending.future.position,null);
  const expired=step(pending,tick('09:32',{},'2026-12-17'));
  assert.equal(expired.option.fills.length,0);
  assert(expired.option.position && expired.option.incomplete);
  assert.match(expired.option.note,/到期/);
});

test('a carried position must exit before resuming and cannot reopen the same day',()=>{
  const s=step(open(),tick('16:00',{option:null,future:null}));
  const next=slot=>tick(slot,{},'2026-12-16');
  const atOpen=step(s,next('09:32'));
  assert.equal(atOpen.option.fills[0].action,'close');
  assert.equal(atOpen.future.fills[0].action,'close');
  assert.equal(atOpen.option.cash,9988.7);
  assert.equal(atOpen.future.cash,9996);
  const retry=step(step(atOpen,next('10:00')),next('10:30'));
  assert.equal(retry.direction,'long');
  assert.equal(retry.option.position,null);
  assert.equal(retry.future.position,null);
  assert.equal(retry.future.fills.length,1);
});

test('half days close at 13:00 ET and holidays cannot produce a new checkpoint',()=>{
  const first=step(null,tick('09:32',{},'2026-11-27'));
  const closed=step(first,tick('13:00',{},'2026-11-27'));
  assert(closed.closed);
  assert.equal(step(closed,tick('09:32',{},'2026-12-25')),closed);
  assert.throws(()=>step(null,tick('09:32',{},'2026-12-25')),/Invalid derivative observation/);
});
