import assert from 'node:assert/strict';
import test from 'node:test';
import {marketTime} from '../src/ai/market-clock.mjs';
import {windowReturn,dayChanges} from '../src/lib/overview-returns.ts';
import {portfolioStats} from '../src/lib/portfolio-stats.ts';
import {applyPrices} from '../src/lib/broker-portfolio.ts';
import {missingSession} from '../src/lib/market-pages.ts';
import {activityBook} from '../src/server/schwab-history.ts';
import {readDevice,restoreDevice,openDevice,sealDevice} from '../src/lib/device-copy.ts';

const at=(d,h=16)=>marketTime('2026-01-0'+d,h);
const row=(id,d,kind,price,shares=0,fee=0)=>({id,at:at(d,10),kind,price,shares,fee,note:''});
const held=[row('a',5,'cash',100),row('b',5,'buy',100,1)];
function feed(prices){
  const marks=prices.flatMap((price,i)=>price?[{price,at:at(5+i)}]:[]);
  return {marks,splits:[],source:'Schwab',dailySource:'Schwab',...marks.at(-1)};
}

test('range changes amount, return, cash flows and curve baseline together',()=>{
  const entries=[...held,row('c',6,'cash',90),row('d',7,'cash-out',30)];
  const {points}=portfolioStats(entries,feed([110,130,130]));
  const value=basis=>windowReturn(points,entries,2,basis);
  assert.equal(value('nav').amount,20);
  assert.equal(value('nav').net,60);
  assert.equal(value('nav').rate,10);
  assert.equal(value('cost').rate,20/110*100);
  assert.equal(value('xirr').rate,null);
  assert.ok(Math.abs(value('twr').rate-10)<1e-8);
  assert.deepEqual(value('nav').curve.map(p=>p.n),[0,20,20]);
  assert.equal(windowReturn(points,entries,1,'nav').amount,0);
  assert.equal(windowReturn(points,entries,30,'nav').amount,30);
});

test('daily assets include closed positions, transfers and cash adjustments without double charging fees',()=>{
  const entries=[...held,row('c',6,'cash',300),row('d',6,'sell',125,1,1),row('e',6,'income',-2)];
  const {points}=portfolioStats(entries,feed([110,125]));
  const result=dayChanges(points,entries);
  assert.deepEqual(result.rows,[{symbol:'TQQQ',pnl:14,fees:1}]);
  assert.equal(result.pnl,12);assert.equal(result.change,312);
  assert.equal(result.deposits,300);assert.equal(result.neutral,-2);
});

test('a missing close invalidates its adjacent day and chain, not a longer endpoint return',()=>{
  const quotes=feed([100,null,130]);
  const {points}=portfolioStats(held,quotes);
  assert.equal(windowReturn(points,held,1,'nav').amount,null);
  assert.equal(dayChanges(points,held),null);
  assert.equal(windowReturn(points,held,3,'twr').rate,null);
  assert.equal(windowReturn(points,held,3,'nav').amount,30);
  assert.equal(windowReturn(points,held,3,'nav').curve[1].n,null);
  assert.match(missingSession(quotes,Date.parse(at(7,17))),/2026-01-06/);
});

test('other quotes stay visible when TQQQ is missing, including a cold start',()=>{
  const prices={SPY:{price:111,at:at(5),close:110,realtime:true}};
  assert.equal(applyPrices(null,prices).assets.SPY.price,111);
  assert.equal(applyPrices(null,prices).price,0);
  const merged=applyPrices(feed([100]),prices);
  assert.equal(merged.assets.SPY.price,111);
  assert.equal(merged.price,100);
  assert.equal(merged.marks[0].price,100);
});

test('normalize only explicit income types and preserve diagnostics without broker descriptions',()=>{
  const items=['CASH DIVIDEND','INTEREST PAYMENT','MARGIN DEBIT INTEREST','DIVIDEND OR INTEREST','private'].map((description,i)=>({
    activityId:i+1,type:i===2?'CASH_DISBURSEMENT':i===4?'TRADE':'DIVIDEND_OR_INTEREST',status:'VALID',
    time:at(6),description,netAmount:i===2?-10:5,
  }));
  const history=activityBook(items,'test',0);
  assert.deepEqual(history.entries.map(r=>r.note).sort(),['分红','利息','融资利息','分红或利息'].sort());
  assert.equal(history.issues[0].day,'2026-01-06');
  assert.doesNotMatch(JSON.stringify(history),/private/);
});

test('encrypted device copy binds its account, merges by id and never includes unrelated storage',async()=>{
  const map=new Map();
  const storage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
  const key='ethan-exec-v1:["test","A"]';
  const plan={day:'2026-01-05',asOf:at(5,10),expiresAt:at(5),id:'abc',checkedAt:4,tickets:[{side:'buy',shares:3,price:90}],ai:false};
  map.set(key,JSON.stringify([plan]));
  map.set('unrelated','never-copy');
  const backup=readDevice('test','A',storage);
  assert.doesNotMatch(JSON.stringify(backup),/never-copy/);
  const password='synthetic-test-only';
  const encrypted=await sealDevice(backup,password,'A');
  assert.doesNotMatch(encrypted,/ethan-exec/);
  await assert.rejects(openDevice(encrypted,password,'B'),/解密/);
  await assert.rejects(openDevice(encrypted,'wrong-passphrase','A'),/解密/);
  const restored=await openDevice(encrypted,password,'A');
  map.set(key,JSON.stringify([{...plan,checkedAt:7}]));
  const merged=restoreDevice('test','A',restored,true,storage);
  assert.equal(merged.plans.length,1);
  assert.equal(merged.plans[0].checkedAt,7);
  assert.equal(readDevice('test','B',storage).plans.length,0);
  assert.equal(map.get('unrelated'),'never-copy');
  const full={...storage,setItem:(k,v)=>{if(k.startsWith('ethan-decisions'))throw Error('quota');map.set(k,v);}};
  assert.throws(()=>restoreDevice('test','A',{...restored,plans:[{...plan,id:'extra'}]},true,full),/存储/);
  assert.equal(readDevice('test','A',storage).plans.length,1);
});
