import assert from 'node:assert/strict';
import test from 'node:test';
import { isTradingDay, researchBook, settlementDay } from '../src/ai/research-book.ts';
import { attachResearch, qqqRegime, researchPlan } from '../src/ai/research-plan.ts';
import { riskPlan } from '../src/ai/plan.ts';

const today='2026-12-09';
const stamp=(day,time='16:00')=>day+'T'+time+':00Z';
const trade=(id,kind,day,price,shares,note='')=>({id,kind,at:stamp(day),price,shares,fee:0,note});
const deposit=trade('cash','cash','2026-08-03',10000,0);
function market(day=today,range=4){
  const bars=[];
  for(let t=Date.parse(day)-86400000;bars.length<45;t-=86400000){
    const d=new Date(t).toISOString().slice(0,10);
    if(isTradingDay(d))bars.unshift({at:stamp(d,'21:00'),open:100,close:100,
      high:100+range/2,low:100-range/2,volume:500});
  }
  return {bars,marks:bars.map(b=>({at:b.at,price:b.close})),splits:[],price:100,at:stamp(day,'17:00'),
    session:{start:stamp(day,'14:30'),end:stamp(day,'21:00')}};
}
function build({day=today,entries=[],range=4,tail=[],risk={},edit=()=>{},change=()=>{}}={}){
  const now=Date.parse(stamp(day,'17:00'));
  const quotes={TQQQ:market(day,range),QQQ:market(day)};
  for(const [i,p] of tail.entries()){
    const index=i-tail.length;
    quotes.QQQ.marks.at(index).price=p;
    Object.assign(quotes.QQQ.bars.at(index),{open:p,high:p+2,close:p,low:p-2});
  }
  edit(quotes);
  const book=researchBook([deposit,...entries],quotes.TQQQ,now);
  const {cash,held}=book;
  const assets=cash+held*quotes.TQQQ.price;
  const settings={maxLossPct:30,maxPositionPct:100,reserveCash:0,research:true,...risk};
  const base=riskPlan({quotes,cash,assets,risk:settings,positions:held?[{symbol:'TQQQ',shares:held}]:[]},now);
  const input={book,base,risk:settings,cash,assets,average:null,held,quotes};
  change(input);
  return researchPlan(input,now);
}

test('flat cash account reproduces the fixed five-sleeve reference ladder at ATR 4%',()=>{
  // Pinned from the research replay for five $1,800 ledgers, without any
  // private market data or research-only dependencies in this test.
  const z=build();
  assert.equal(z.status,'normal');
  assert.equal(z.asOf,'2026-12-08');
  assert.equal(z.core,0);
  assert.equal(z.held,0);
  assert.equal(z.available,9000);
  assert.equal(z.vol,.04);
  assert.equal(z.buyShares,65);
  assert.equal(z.reserved,6024.28);
  assert.deepEqual(z.orders.map(t=>t.sleeve),[1,2,3,4,5]);
  assert.deepEqual(z.orders.map(t=>t.orders.map(o=>o.price)),[
    [93.12,93.06,93,92.93,92.87],
    [92.87,92.81,92.75,92.68,92.62],
    [92.62,92.56,92.5,92.43,92.37],
    [92.37,92.31,92.25,92.18,92.12],
    [92.12,92.06,92,91.93,91.87],
  ]);
  for(const g of z.orders){
    assert.equal(g.budgetPct,.7);
    assert.deepEqual(g.orders.map(o=>o.shares),[3,2,3,2,3]);
  }
  const attached=attachResearch({cycle:{},version:3},z);
  assert.equal(attached.version,4);
  assert.equal(attached.maxAmount,z.reserved);
  assert.equal(attached.maxShares,z.buyShares);
  assert.equal(attached.action,'conditional_buy');
  assert.equal('cycle' in attached,false);
});

test('the ATR multiplier clamps to half and double, and quotes do not move the ladder',()=>{
  const low=build({range:1}),high=build({range:10});
  assert.deepEqual(low.orders[0].orders.map(t=>[t.price,t.shares]),[[96.56,4],[96.53,3],[96.5,4],[96.46,3],[96.43,4]]);
  assert.deepEqual(high.orders[0].orders.map(t=>[t.price,t.shares]),[[86.25,1],[86.12,2],[86,1],[85.87,2],[85.75,1]]);
  assert.equal(low.buyShares,90);
  assert.equal(high.buyShares,35);
  assert.equal(high.orders[0].budgetPct,.35);
  assert.equal(low.orders[0].budgetPct,1);
  assert.deepEqual(build({edit:q=>{q.TQQQ.price=93;}}).orders,build().orders);
});

test('QQQ hysteresis remembers a fall, then permits one recovery session at prior close',()=>{
  assert.equal(build({tail:[98]}).status,'normal');
  const paused=build({tail:[90,98]});
  assert.equal(paused.status,'paused');
  assert.equal(paused.buyShares,0);
  assert(paused.reserved===0);
  const resumed=build({tail:[90,98,101]});
  assert.equal(resumed.status,'resumed');
  assert.equal(resumed.buyShares,65);
  assert.equal(resumed.reserved,6513);
  for(const s of resumed.orders){
    assert(Math.abs(s.budgetPct-.775)<1e-12);
    assert.deepEqual(s.orders,[{price:100,shares:13}]);
  }
  assert.equal(build({tail:[90,98,101,101]}).status,'normal');
  assert.equal(qqqRegime(undefined,Date.parse(stamp(today))).status,'blocked');
});

test('account-wide cash, position and stress ceilings constrain simultaneous fills',()=>{
  const limited=build({risk:{reserveCash:8000}});
  assert.equal(limited.available,1000);
  assert(limited.reserved>0&&limited.reserved<=limited.available);
  const position=build({risk:{maxPositionPct:10}});
  assert(position.reserved>0&&position.reserved<=1000);
  const risk=build({risk:{maxLossPct:1}});
  assert(risk.buyShares>0&&risk.buyShares*8<=100);
  for(const z of [limited,position,risk]){
    const levels=z.orders.flatMap(g=>g.orders);
    assert.equal(levels.reduce((n,o)=>n+o.shares,0),z.buyShares);
    assert.equal(Math.ceil(levels.reduce((n,o)=>n+o.price*o.shares,0)*1.002*100-1e-8)/100,z.reserved);
    assert(levels.every(l=>Number.isInteger(l.shares)&&l.shares>=0));
  }
  const spent=build({risk:{reserveCash:10000}});
  assert.equal(spent.buyShares,0);
  const bought=build({entries:[trade('buy','buy',today,94,2,'[1档]')]});
  assert.equal(bought.buyShares,0);
  assert(bought.reserved===0);
  assert(bought.reasons.length);
});

test('a sale does not finance orders before T+1 including a bank holiday with the exchange open',()=>{
  const entries=[trade('buy','buy','2026-11-09',100,95,'[2档]'),
    trade('sell','sell','2026-11-10',100,95,'[2档]')];
  assert.equal(settlementDay('2026-11-10'),'2026-11-12');
  for(const day of ['2026-11-10','2026-11-11']){
    const z=build({day,entries});
    assert.equal(z.status,'normal');
    assert.equal(z.pending,9500);
    assert.equal(z.buyShares,0);
  }
  const later=build({day:'2026-11-12',entries});
  assert.equal(later.pending,0);
  assert.equal(later.buyShares,65);
});

test('only post-entry completed highs activate the stop, which remains live during a buy pause',()=>{
  const entries=[trade('core','buy','2026-12-04',80,10,'[底仓]'),
    trade('rolling','buy','2026-12-07',90,7,'[1档]')];
  const before=build({entries,edit:q=>{q.TQQQ.bars.at(-2).high=150;}});
  assert.equal(before.core,10);
  assert.equal(before.lots.length,1);
  assert.equal(before.lots[0].activation,104.4);
  assert.equal(before.lots[0].peak,102);
  assert.equal(before.lots[0].stop,null);
  assert.equal(before.sellShares,0);
  const active=build({entries,tail:[90],edit:q=>{q.TQQQ.bars.at(-1).high=110;}});
  assert.equal(active.status,'paused');
  assert.equal(active.buyShares,0);
  assert.equal(active.lots[0].cost,630);
  assert.equal(active.lots[0].stop,106.7);
  assert.equal(active.sellShares,7);
  assert.equal(active.lots[0].triggered,true);
  assert.equal(build({entries,edit:q=>{q.TQQQ.bars.at(-1).high=110;q.TQQQ.price=108;}}).sellShares,0);
});

test('stale or incomplete feeds and inconsistent balances suppress both buys and sales',()=>{
  const entries=[trade('buy','buy','2026-12-04',75,10,'[1档]')];
  const eligible=q=>{q.TQQQ.price=98;};
  assert.equal(build({entries,edit:eligible}).sellShares,10);
  for(const setup of [
    {edit:q=>{q.TQQQ.at=stamp(today,'16:39');}},
    {edit:q=>{q.QQQ.marks.splice(-25,1);}},
    {edit:q=>{q.TQQQ.bars.pop();}},
    {edit:q=>{q.TQQQ.bars.at(-1).low=1000;}},
    {edit:q=>{q.TQQQ.marks.pop();q.TQQQ.bars.pop();}},
    {edit:q=>{delete q.TQQQ.session;}},
    {change:i=>{i.held++;}},
    {change:i=>{i.cash--;}},
  ]){
    const z=build({entries,...setup,edit:q=>{eligible(q);setup.edit?.(q);}});
    assert.equal(z.status,'blocked');
    assert.equal(z.buyShares+z.sellShares,0);
    assert(z.reserved===0);
    assert(z.reasons.length);
    assert(z.orders.every(g=>g.orders.every(o=>o.shares===0)));
  }
});
