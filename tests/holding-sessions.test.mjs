import test from 'node:test';
import assert from 'node:assert/strict';
import {marketTime} from '../src/ai/market-clock.mjs';
import {requiredCloses} from '../src/lib/holding-sessions.ts';
import {displayBalance} from '../src/lib/portfolio-stats.ts';
import {value} from '../src/portfolio.ts';

const day=d=>'2026-12-'+d;
const at=(d,h=10,m=0)=>marketTime(day(d),h,m);
const now=(d,h=16,m=0)=>Date.parse(at(d,h,m));
const trade=(symbol,d,kind='buy',shares=1,h=10)=>({
  id:[symbol,d,h,kind].join('-'),symbol,kind,shares,price:10,fee:0,note:'',at:at(d,h),
});

test('benchmarks start before initial funding and only request completed US sessions',()=>{
  assert.equal(requiredCloses([],now(28)).size,0);
  const deposit=trade(undefined,24,'cash',0);
  const before=requiredCloses([deposit],now(24,12,59));
  for(const symbol of ['TQQQ','QQQ','SPY'])assert.deepEqual(before.get(symbol),[day(23)]);
  const after=requiredCloses([deposit,trade('SPY',28)],now(28));
  for(const symbol of ['TQQQ','QQQ','SPY'])assert.deepEqual(after.get(symbol),[23,24,28].map(day));
  assert.deepEqual(requiredCloses([trade('QQQ',28)],now(28)).get('QQQ'),[day(24),day(28)]);
});

test('held sessions respect split-adjusted quantities, partial exits, reopening and flat intervals',()=>{
  const rows=[
    trade('AAA',21),{...trade('AAA',22,'split'),price:2},trade('AAA',22,'sell',1,11),
    trade('AAA',23,'sell'),trade('AAA',28),trade('BBB',22),trade('BBB',22,'sell',1,12),
    trade('CCC',23,'dividend',0),trade('DDD',23,'income',0),
  ].reverse();
  const result=requiredCloses(rows,now(28));
  assert.deepEqual(result.get('AAA'),[21,22,28].map(day));
  assert.deepEqual(result.get('BBB'),[]);
  assert.equal(result.has('CCC'),false);
  assert.equal(result.has('DDD'),false);
});

test('a true late fill needs a subsequent quote, while a date-only short-session fill uses its close',()=>{
  const legacy={...trade('CCC',24,'buy',1,16),tradeDate:day(24),datePrecision:'day'};
  const result=requiredCloses([
    trade('AAA',24,'buy',2,14),trade('BBB',23,'buy',2),trade('BBB',24,'sell',1,14),
    legacy,trade('DDD',24,'buy',1,13),trade('DDD',24,'dividend',0,14),
  ],now(28));
  assert.deepEqual(result.get('AAA'),[day(28)]);
  assert.deepEqual(result.get('BBB'),[day(23),day(28)]);
  assert.deepEqual(result.get('CCC'),[day(24),day(28)]);
  assert.deepEqual(result.get('DDD'),[day(24),day(28)]);
  assert.equal(legacy.at,at(24,16));
});

const quote=(d,h,price,close)=>({
  at:at(d,h),price,source:'嘉信休市 / 盘外',dailySource:'Schwab',splits:[],
  marks:[{at:at(d,d===24?13:16),price:close}],
});
const entries=[trade('AAA',24),trade('BBB',24)];
const market={...quote(28,18,100,90),assets:{AAA:quote(28,16,12,12),BBB:quote(28,18,25,20)}};

test('asynchronous after-hours quotes can display a complete closing portfolio without altering the live feed',()=>{
  const ledger=[...entries,{...trade(undefined,28,'income',0,17),price:1}];
  assert.equal(value(ledger,market,null).total,null);
  const {b,closeDay}=displayBalance(ledger,market,now(28,18));
  assert.equal(closeDay,day(28));
  assert.deepEqual(b.positions.map(p=>p.marketValue),[12,20]);
  assert.equal(b.total,13);
  assert.equal(value(ledger,market,null).total,null);
  const fresh={...market,assets:{...market.assets,AAA:quote(28,18,14,12)}};
  assert.equal(displayBalance(entries,fresh,now(28,18)).b.total,19);
  assert.equal(displayBalance(entries,fresh,now(28,18)).closeDay,null);
});

test('close fallback rejects incomplete or stale bars, active trading, and later position changes',()=>{
  const missing={...market,assets:{...market.assets,AAA:quote(24,13,12,12)}};
  const changed=[...entries,trade('AAA',28,'buy',1,17)];
  for(const [rows,m,t] of [
    [entries,missing,now(28,18)],[entries,market,now(29,8)],[entries,market,now(29,11)],
    [entries,market,now(29,18)],[changed,market,now(28,18)],
  ]){
    const result=displayBalance(rows,m,t);
    assert.equal(result.closeDay,null);
    assert.equal(result.b.total,null);
  }
  const short={...quote(24,15,99,90),assets:{AAA:quote(24,13,12,12),BBB:quote(24,15,25,20)}};
  assert.equal(displayBalance(entries,short,now(24,15)).closeDay,day(24));
});
