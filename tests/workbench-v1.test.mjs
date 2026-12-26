import assert from 'node:assert/strict';
import test from 'node:test';
import {marketTime} from '../src/ai/market-clock.mjs';
import {receiptHistory} from '../src/ai/broker-orders.ts';
import {closeMap,followThrough,missedOrders,statsForPlans,updateArchive} from '../src/lib/execution-review.ts';
import {intradayReturn} from '../src/server/intraday-return.ts';
const day='2026-12-24',prior='2026-12-23';
const ms=(d,h,m=0)=>Date.parse(marketTime(d,h,m));
const iso=t=>new Date(t).toISOString();
const account='fake-ref';
const plan={day,accountRef:account,id:'p',asOf:marketTime(day,10),expiresAt:marketTime(day,11),
  orders:[{id:'buy-1000',side:'buy',shares:4,price:10}]};
const receipt={enteredTime:marketTime(day,10,1),duration:'DAY',session:'NORMAL',orderStrategyType:'SINGLE',
  orderType:'LIMIT',price:10,status:'FILLED',quantity:4,filledQuantity:4,orderId:'do-not-store-me',
  orderLegCollection:[{instrument:{symbol:'TQQQ',assetType:'EQUITY'},instruction:'BUY',quantity:4}],
  orderActivityCollection:[{activityType:'EXECUTION',executionType:'FILL',executionLegs:[{quantity:4,price:9.75}]}]};
const now=ms('2026-12-28',12);
test('archived fills bind to one account, time window, order and plan revision',()=>{
 const feeds=receiptHistory([receipt,{...receipt,enteredTime:marketTime(prior,10)}],now);
 assert.deepEqual(feeds.map(f=>f.day),[day,prior]);
 assert.equal(updateArchive([],plan,'different',feeds).length,0);
 const rows=updateArchive([],plan,account,feeds);
 assert.equal(JSON.stringify(rows).includes('do-not-store-me'),false);
 assert.deepEqual(statsForPlans(rows).p,{executed:1,planned:1,checked:1,slippage:-1,day});
 assert.deepEqual(updateArchive(rows,plan,account,[]),rows);
 const versions=updateArchive(rows,{...plan,id:'p2'},account,feeds);
 for(const r of Object.values(statsForPlans(versions)))assert.equal(r.executed,0);
 const late=updateArchive([],{...plan,asOf:marketTime(day,10,10)},account,feeds);
 assert.equal(statsForPlans(late).p.checked,0);
});
test('truncated reports and missing fill legs are not executions, canceled unfilled orders remain reviewable',()=>{
 const read=orders=>statsForPlans(updateArchive([],plan,account,receiptHistory(orders,now))).p;
 assert.equal(read(Array(5000).fill(receipt)).checked,0);
 assert.equal(read([{...receipt,orderActivityCollection:[]}]).checked,0);
 assert.equal(read([{...receipt,filledQuantity:0,status:'CANCELED',orderActivityCollection:[]}]).checked,1);
 assert.equal(read([{...receipt,filledQuantity:0,status:'WORKING',orderActivityCollection:[]}]).checked,0);
});
test('future horizons skip holidays without substituting missing closes',()=>{
 const m=closeMap([{at:marketTime('2026-12-28',16),price:110},{at:marketTime('2026-12-29',16),price:80}]);
 const [a,b,c]=followThrough(day,100,m);
 assert(Math.abs(a-10)<1e-9);
 assert.equal(b,null);assert.equal(c,null);
 const split=followThrough(day,200,m,[{at:marketTime('2026-12-28',9),ratio:2}]);
 assert(Math.abs(split[0]-10)<1e-9);
});
test('unmatched plans require expiry and opt-in, never change verified statistics or include ambiguous orders',()=>{
 const rows=updateArchive([],plan,account,[]);
 assert.equal(missedOrders(rows,false,now).length,0);
 assert.equal(missedOrders(rows,true,ms(day,10,2)).length,0);
 assert.equal(missedOrders(rows,true,now)[0].confirmed,false);
 assert.equal(statsForPlans(rows).p.checked,0);
 const duplicate=receiptHistory([receipt,{...receipt,orderId:'2'}],now);
 assert.equal(missedOrders(updateArchive(rows,plan,account,duplicate),true,now).length,0);
 const canceled=receiptHistory([{...receipt,filledQuantity:0,status:'CANCELED',orderActivityCollection:[]}],now);
 assert.equal(missedOrders(updateArchive(rows,plan,account,canceled),false,now)[0].confirmed,true);
});
const entry=(id,kind,at,shares,price,symbol='TQQQ')=>({id,kind,at:iso(at),shares,price,symbol,fee:0,note:''});
const start=ms(day,9,30);
const fixture={
 account,at:start+240000,
 entries:[entry('a','cash',ms(prior,9),0,200),entry('b','buy',ms(prior,10),10,10),
   entry('c','sell',start+60000,5,13),entry('d','cash',start+80000,0,500),
   entry('e','buy',start+160000,2,50,'SPY')],
 daily:async()=>[{at:marketTime(prior,16),close:11}],
 minutes:async symbol=>[0,1,2,3].filter(i=>symbol!=='SPY'||i!==2)
   .map(i=>({at:iso(start+i*60000),close:symbol==='SPY'?52:12+i})),
};
test('one-minute account return tracks fills, excludes deposits and never carries a missing position quote',async()=>{
 const report=await intradayReturn(fixture,start+245000);
 assert.equal(report.complete,false);
 assert.deepEqual(report.curve.map(c=>c.n),[10,20,null,34]);
 assert(report.curve[2].gapReason);
 assert(!JSON.stringify(report).includes('SPY'));
 const missing=await intradayReturn({...fixture,daily:async()=>[]},start+245000);
 assert.equal(missing.baselineMissing,true);
 assert.deepEqual(missing.curve,[]);
});
test('the 1-day chart uses the last trading day outside market hours, including early closing fills',async()=>{
 const close=ms(day,13);
 const r=await intradayReturn({...fixture,at:now,entries:[fixture.entries[0],fixture.entries[1],
  entry('final','sell',close,10,13)],minutes:async()=>[]},ms('2026-12-28',8));
 assert.equal(r.day,day);
 assert.equal(r.curve.length,210);
 assert.equal(r.curve.at(-1).n,20);
 assert.equal(r.complete,true);
});
test('a date-only trade on a shortened session is valued at its true close and excluded from next-day profit',async()=>{
 const next='2026-12-28';
 const record={...entry('buy','buy',ms(day,16),100,10),tradeDate:day,datePrecision:'day'};
 const sample={account,at:now,entries:[entry('fund','cash',ms(prior,9),0,2000),record],
   daily:async()=>[{at:marketTime(day,13),close:12}],
   minutes:async()=>[{at:marketTime(day,12,59),close:12},{at:marketTime(next,9,30),close:13}]};
 assert.equal((await intradayReturn(sample,ms(day,13))).curve.at(-1).n,200);
 assert.equal((await intradayReturn(sample,ms(next,9,31))).curve[0].n,100);
 assert.equal(record.at,iso(ms(day,16)));
});
