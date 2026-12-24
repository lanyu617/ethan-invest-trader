import test from 'node:test';
import assert from 'node:assert/strict';
import {dayReceipts,matchReceipt,heldIds} from '../src/ai/broker-orders.ts';
import {minuteSummary} from '../src/ai/intraday.ts';
import {readMarkets} from '../src/server/schwab-data.ts';

const day='2025-12-12',start=Date.parse(day+'T14:30:00Z'),now=start+60000*30;
const plan={asOf:new Date(start).toISOString(),expiresAt:new Date(now).toISOString(),day,
  orders:[{id:'buy-5500',price:55,shares:5,side:'buy'},{id:'sell-4500',price:45,shares:3,side:'sell'}]};
const ticket={orderId:12982,session:'NORMAL',orderStrategyType:'SINGLE',duration:'DAY',orderType:'LIMIT',price:55,
  enteredTime:new Date(start+10000).toISOString(),status:'WORKING',filledQuantity:0,
  orderLegCollection:[{instrument:{symbol:'TQQQ',assetType:'EQUITY'},quantity:5,instruction:'BUY'}]};
const check=(...rows)=>matchReceipt(plan,plan.orders[0],dayReceipts(rows,now),now).text;
test('Schwab Day orders track exact limit and stop tickets, never expose order IDs',()=>{
  assert.equal(check(ticket),'已挂单');
  const etf={symbol:'TQQQ',assetType:'COLLECTIVE_INVESTMENT',type:'EXCHANGE_TRADED_FUND'};
  assert.equal(check({...ticket,orderLegCollection:[{...ticket.orderLegCollection[0],instrument:etf}]}),'已挂单');
  assert.equal(check({...ticket,filledQuantity:2}),'部分成交 2/5');
  assert.equal(check({...ticket,filledQuantity:5,status:'FILLED'}),'已成交 5/5');
  assert.equal(check({...ticket,filledQuantity:2,status:'CANCELED'}),'部分成交后撤单 2/5');
  for(const [s,label] of [['CANCELED','已撤单'],['REJECTED','已拒绝'],['EXPIRED','已过期'],['REPLACED','已改单']])
    assert.equal(check({...ticket,status:s}),label);
  const feed=dayReceipts([{...ticket,orderType:'STOP',price:0,stopPrice:45,
    orderLegCollection:[{...ticket.orderLegCollection[0],quantity:3,instruction:'SELL'}]}],now);
  assert.deepEqual(heldIds(plan,feed,now),['sell-4500']);
  assert.ok(!JSON.stringify(feed).includes('12982'));
});
test('no price-only matches, stale, duplicate and ambiguous receipts suppress false reminders',()=>{
  assert.equal(check(),'未匹配');
  assert.equal(check({...ticket,price:55.01}),'未匹配');
  assert.equal(check(ticket,{...ticket,orderId:12983}),'同价待核对');
  for(const patch of [{duration:'GOOD_TILL_CANCEL'},{session:'SEAMLESS'},{quantity:4},{orderStrategyType:'TRIGGER'},
    {enteredTime:new Date(start-1).toISOString()},{orderId:null}])
    assert.equal(check({...ticket,...patch}),'同价待核对');
  assert.equal(check({...ticket,status:'FILLED'}),'待核对');
  assert.equal(check(ticket,ticket),'待同步');
  assert.equal(matchReceipt(plan,plan.orders[0],dayReceipts([ticket],now),now+800000).text,'待同步');
});
test('closed regular minutes, same-time volume, rolling intervals, gaps and conflicting duplicates',async()=>{
  const candles=[];
  for(let d=4;d>=0;d--)for(let n=0;n<=30;n++) candles.push({datetime:start-86400000*d+n*60000,
    open:10+n,high:12+n,low:10+n,close:11+n,volume:d?100:200});
  const api=readMarkets(async(path,query)=>{
    assert.equal(path,'pricehistory');assert.equal(query.needExtendedHoursData,'false');
    return {symbol:'TQQQ',candles};
  });
  candles.push({...candles.at(-1),datetime:start-60000});
  const read=()=>api.minutes('TQQQ',start-5*86400000,now+2000);
  const bars=await read(), data=minuteSummary(bars,now);
  assert.equal(data.count,30);
  assert.equal(data.close,40);
  assert.equal(data.vwap,25.5);
  assert.equal(data.rsi14,100);
  assert.equal(data.atr14,2);
  assert.equal(data.relativeVolume,2);
  assert.equal(data.maxCloseDrawdownPct,0);
  assert.deepEqual(data.windows.map(b=>b.minutes),[1,5,15,30]);
  assert.equal(minuteSummary(bars,start+60000).rsi14,null);
  candles.push({...candles.at(-1),datetime:start+60000,high:200});
  assert.equal(minuteSummary(await read(),now),null);
});
test('derivative quotes bind exact contracts and reject delayed or crossed markets',async()=>{
  let price={quoteTime:now,askPrice:2,bidPrice:1.9};
  let realtime=true;
  const api=readMarkets(async(path,{symbols})=>{
    assert.equal(path,'quotes');assert.equal(symbols,'QQQ   251215C00600000');
    return {[symbols]:{symbol:symbols,assetMainType:'OPTION',realtime,quote:price,
      reference:{multiplier:100,contractType:'C',expirationYear:2025,expirationMonth:12,expirationDay:15}}};
  });
  const option=()=>api.contract('QQQ251215C00600000','2025-12-15');
  assert.equal((await option()).bid,1.9);
  price.securityStatus='Halted';assert.equal(await option(),null);
  price.securityStatus='Normal';assert.equal((await option()).bid,1.9);
  price.bidPrice='1.9';assert.equal(await option(),null);
  price.bidPrice=1.9;
  realtime=false;assert.equal(await option(),null);
  realtime=true;price.askPrice=1;assert.equal(await option(),null);
  assert.equal(await api.contract('MNQ=F','2026-03-20'),null);
});

test('stock monitoring requests the held name only and ignores halted quotes',async()=>{
  const quote={quoteTime:now,askPrice:100,bidPrice:99,securityStatus:'Normal'};
  let calls=0;
  const api=readMarkets(async(path,{symbols})=>{
    calls++;
    assert.equal(symbols,'NVDA');
    return {NVDA:{symbol:'NVDA',assetMainType:'EQUITY',realtime:true,quote}};
  });
  assert.equal((await api.screen('NVDA')).NVDA.ask,100);
  quote.securityStatus='Halted';
  assert.deepEqual(await api.screen('NVDA'),{});
  assert.deepEqual(await api.screen('unknown'),{});
  assert.equal(calls,2);
});

test('MNQ quotes must refer to the exact listed month, tradable tick and expiry',async()=>{
  const quote={quoteTime:now,bidPrice:25000,askPrice:25000.25,lastPrice:25000,tradeTime:now};
  const api=readMarkets(async(path,{symbols})=>{
    assert.equal(symbols,'/MNQH26');
    return {[symbols]:{symbol:symbols,assetMainType:'FUTURE',realtime:true,quote,
      reference:{futureExpirationDate:Date.parse('2026-03-20T14:00Z')}}};
  });
  const get=()=>api.contract('MNQH26.CME','2026-03-20');
  assert.equal((await get()).ask,25000.25);
  assert.equal(await api.contract('MNQH26.CME','2026-03-19'),null);
  quote.askPrice=25000.12;
  assert.equal(await get(),null);
});
