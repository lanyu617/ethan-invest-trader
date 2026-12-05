import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validateEntries,book,value,history,periods,beijingDay,periodKey} from '../src/portfolio.ts';
import {parseChart,market} from '../server/market.mjs';
const buy=(id,price,shares,day,kind='buy',fee=0)=>({id,price,shares,at:`2026-01-${day}T15:00:00Z`,kind,fee,note:''});
test('out-of-order fills replay weighted cost and realized P&L including fees',()=>{
 const e=validateEntries([buy('2',20,10,'03'),buy('1',10,10,'02'),buy('3',30,5,'04','sell',1)]);
 const b=book(e);assert.equal(b.shares,15);assert.equal(b.average,15);assert.equal(b.realized,74);
 const v=value(e,null,{price:40,at:'2026-01-05T20:00:00Z'});assert.equal(v.unrealized,375);assert.equal(v.total,449);assert.equal(v.rate,449/300*100);
 assert.throws(()=>book([buy('1',10,1,'02','sell')]));
});
test('split preserves total cost, dividend is counted once, closed position needs no quote',()=>{
 const e=[buy('1',100,10,'02'),buy('2',60,20,'04','sell')];const m={price:60,at:'2026-01-05T21:00:00Z',marks:[],splits:[{at:'2026-01-03T05:00:00Z',ratio:2}],source:'test'};
 const v=value([...e,buy('3',20,0,'05','dividend',2)],m,null);assert.equal(v.shares,0);assert.equal(v.total,218);assert.equal(v.dividends,18);
 const manual=[e[0],buy('split',2,1,'03','split'),e[1]];assert.equal(book(manual,m).shares,0);
});
test('stale quote after new trade cannot invent current valuation',()=>{
 assert.equal(value([buy('1',100,1,'04')],null,{price:90,at:'2026-01-03T20:00:00Z'}).total,null);
});
test('Beijing day and Monday weekly periods',()=>{
 assert.equal(beijingDay('2026-01-01T21:00:00Z'),'2026-01-02');assert.equal(periodKey('2026-01-04','week'),'2025-12-29 周');
});
test('period profits exclude purchase flows and incomplete opening marks stay unknown',()=>{
 const e=[buy('1',10,10,'02'),buy('2',12,10,'03')];
 const m={price:15,at:'2026-01-04T21:00:00Z',marks:[{price:11,at:'2026-01-02T21:00:00Z'},{price:12,at:'2026-01-03T21:00:00Z'}],splits:[],source:'test'};
 const h=history(e,m);assert.deepEqual(h.map(p=>p.total),[10,20,80]);assert.deepEqual(periods(h,'day',e).map(p=>p.pnl),[10,10,60]);
 const sparse={...m,at:'2026-05-01T21:00:00Z',marks:[]};assert.equal(periods(history(e,sparse),'day',e)[0].complete,false);assert.equal(periods(history(e,sparse),'year',e)[0].complete,true);
});
test('duplicate IDs, invalid fees, and future fills rejected',()=>{assert.throws(()=>validateEntries([buy('1',1,1,'02'),buy('1',1,1,'03')]));assert.throws(()=>validateEntries([buy('1',1,1,'02','buy',-1)]));assert.throws(()=>validateEntries([{...buy('1',1,1,'02'),at:'2099-01-01T00:00:00Z'}]));});
test('Yahoo split-adjusted historical close restored to contemporaneous raw price',()=>{
 const stamp=Date.parse('2026-01-05T21:00:00Z')/1000;
 const m=parseChart({chart:{result:[{meta:{symbol:'TQQQ',currency:'USD',regularMarketPrice:60,regularMarketTime:stamp},timestamp:[Date.parse('2026-01-02T14:30:00Z')/1000],indicators:{quote:[{close:[50]}]},events:{splits:{one:{date:Date.parse('2026-01-05T14:30:00Z')/1000,numerator:2,denominator:1}}}}]}});
 assert.equal(m.marks[0].price,100);assert.equal(m.marks[0].at,'2026-01-02T21:00:00.000Z');assert.equal(m.splits[0].ratio,2);
});

test('Yahoo monthly fallback is rejected; live request uses explicit daily bounds',async()=>{
 const meta={symbol:'TQQQ',currency:'USD',regularMarketPrice:60,regularMarketTime:Date.parse('2026-01-05T21:00:00Z')/1000};
 assert.throws(()=>parseChart({chart:{result:[{meta:{...meta,dataGranularity:'1mo'}}]}}),/daily/);
 const original=globalThis.fetch;
 let requests=0;
 globalThis.fetch=async(url)=>{
  requests++;
  const query=new URL(url).searchParams;
  assert.equal(query.get('interval'),'1d');assert.equal(query.get('period1'),'1265673600');assert(query.get('period2'));assert.equal(query.has('range'),false);
  return Response.json({chart:{result:[{meta:{...meta,dataGranularity:'1d'},timestamp:[],events:{}}]}});
 };
 try{assert.equal((await market()).price,60);await market();assert.equal(requests,1);await market({force:true});assert.equal(requests,2);}finally{globalThis.fetch=original;}
});
