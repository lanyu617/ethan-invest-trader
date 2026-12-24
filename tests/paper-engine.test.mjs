import test from 'node:test';
import assert from 'node:assert/strict';
import { earlyClose, marketTime } from '../src/ai/market-clock.mjs';
import { isTradingDay, nextDay } from '../src/ai/market-session.ts';
import { compactSeed, markClose, mergeMinutes, newSession, observe, settle, startPaper, validateSeed } from '../src/ai/paper-engine.ts';
import { labKeys,labStats } from '../src/ai/strategy-lab.ts';

const first='2026-12-14', second='2026-12-15';
const iso=t=>new Date(t).toISOString();
const cents=n=>Math.round(n*100)/100;
const at=(frame,i)=>Date.parse(frame.start)+60000*i;
const minute=(frame,i,open=100,low=open,close=open)=>({at:iso(at(frame,i)),open,low,high:Math.max(open,close),close});
const full=(frame,price=100)=>Array.from({length:(Date.parse(frame.end)-Date.parse(frame.start))/60000},(_,i)=>minute(frame,i,price));
const carry=(result,day)=>({ledger:result.ledger,frame:newSession(day,result.row.day)});
const limits=(orders,account='ai')=>orders.filter(o=>o.account===account && o.kind==='limit');
const total=orders=>orders.reduce((n,o)=>n+o.shares,0);

// At a prior close of 100 and ATR of 4 the regular ladder spans $93.12 to $91.87.
function quote(frame,observed,price=100,history={},splits=[]) {
  const bars=[];
  for(let d=nextDay(frame.day,-1);bars.length<60;d=nextDay(d,-1)) {
    if(isTradingDay(d)) bars.unshift({at:marketTime(d,earlyClose(d)?13:16),open:100,close:100,
      low:98,high:102,volume:1000,...history[d]});
  }
  return {price,at:iso(observed),bars,marks:bars.map(b=>({at:b.at,price:b.close})),splits,
    source:'fixture',session:{start:frame.start,end:frame.end}};
}
function tick(frame,slot,observed,price=100,history={},splits=[]) {
  return {slot,day:frame.day,observed,now:observed,decision:null,
    tqqq:quote(frame,observed,price,history,splits),qqq:quote(frame,observed)};
}
function open(state,price=100,history={},splits=[]) {
  // Opening task runs a few seconds into the 09:32 minute.
  const {frame}=state;
  assert(observe(state,tick(frame,'09:32',at(frame,2)+2000,price,history,splits),[]));
  assert.equal(frame.signals.length,2);
}
function review(state,verdict='observe',applied=true,delay=15000) {
  const {frame}=state;
  const t=tick(frame,'10:30',at(frame,60));
  t.now+=delay;
  t.decision={at:iso(t.now),verdict,reason:'test',model:'mock',applied,canceled:0};
  assert(observe(state,t,[]));
}
function close(state,bars,price=bars.at(-1).close) {
  const {frame}=state;
  assert(observe(state,tick(frame,earlyClose(frame.day)?'13:00':'16:00',Date.parse(frame.end),price,{},frame.splits),bars));
  return settle(state);
}

test('minutes are immutable, ordered and complete before use, including a half day and close corrections',()=>{
  const f=newSession('2026-11-27'), bars=full(f);
  assert.equal(bars.length,210);
  assert.throws(()=>newSession('2026-11-26'));
  mergeMinutes(f,[minute(f,-1),bars[1],bars[0],minute(f,0,88),minute(f,2,100,101),
    minute(f,3,NaN),minute(f,3.5),bars[4]],at(f,4)+59000);
  assert.deepEqual(f.bars,bars.slice(0,2));
  mergeMinutes(f,[minute(f,0,12)],at(f,1));
  assert.deepEqual(f.bars,bars.slice(0,2));
  mergeMinutes(f,[...bars,minute(f,210)],at(f,300));
  assert.deepEqual(f.bars,bars);
  markClose(f,quote(f,at(f,209),88));
  assert.equal(f.official,null);
  const later=quote(f,at(f,215),77);
  later.marks.push({at:f.end,price:101.37});
  markClose(f,later);
  assert.equal(f.official,101.37);
});

test('late and duplicate callbacks cannot rewind snapshots, alter a verdict or prepare duplicate orders',()=>{
  const state=startPaper(first),f=state.frame;
  assert.equal(settle(state),null);
  const stale=tick(f,'09:32',at(f,2));
  stale.qqq.at=iso(at(f,-1));
  assert(observe(state,stale,[]));
  assert.equal(f.snapshots[0].qqq,null);
  assert.equal(f.signals.length,0);
  review(state);
  assert.equal(f.signals.length,2);
  const snapshot=structuredClone(state);
  const valid=tick(f,'11:00',at(f,90));
  for(const invalid of [tick(f,'10:00',at(f,30)),{...valid,slot:'10:30'},
    {...valid,day:second},{...valid,now:valid.observed-1}]) {
    assert.equal(observe(state,invalid,[minute(f,0)]),false);
    assert.deepEqual(state,snapshot);
  }
  assert(observe(state,valid,[]));
  assert.deepEqual(f.tickets,snapshot.frame.tickets);
});

test('a review timestamp outside its observation window cannot influence orders',()=>{
  for(const drift of [-1,30001]) {
    const state=startPaper(first),f=state.frame;
    open(state);
    const t=tick(f,'10:30',at(f,60));
    t.now+=30000;
    t.decision={at:iso(t.observed+drift),verdict:'avoid',reason:'test',model:'mock',applied:true,canceled:0};
    assert(observe(state,t,[]));
    assert.equal(f.decision,null);
  }
});

test('all accounts enter on the same next full minute, then a 2:1 split preserves value and cash',()=>{
  const state=startPaper(first),bars=full(state.frame);
  open(state);
  bars[1].low=bars[2].low=85;
  const one=close(state,bars);
  assert.deepEqual(one.row.detail.shares,{hold:99,rules:9,ai:9});
  assert.deepEqual(one.row.detail.cash,{hold:90.1,rules:9099.1,ai:9099.1});
  assert.deepEqual(one.row.point.trades,{hold:1,rules:1,ai:1});
  assert(one.row.detail.orders.filter(o=>o.fill).every(o=>o.fill.at===bars[3].at));
  assert(limits(one.row.detail.orders).every(o=>o.status==='expired'));
  assert.equal(state.ledger.ai.length,1);
  assert.deepEqual(settle(state),one);

  const next=carry(one,second);
  open(next,50,{[first]:{low:85}},[{at:marketTime(second,0),ratio:2}]);
  const two=close(next,full(next.frame,50));
  assert.equal(two.row.detail.signals[0].prior,50);
  assert.deepEqual(two.row.detail.shares,{hold:198,rules:18,ai:18});
  assert.deepEqual(two.row.detail.cash,one.row.detail.cash);
  assert.deepEqual(two.row.point.equity,one.row.point.equity);
  assert.deepEqual(two.row.point.trades,{hold:0,rules:0,ai:0});
});

test('a 10:30:15 veto preserves earlier and in-progress minute fills, canceling only later limits',()=>{
  const state=startPaper(first),f=state.frame,bars=full(f);
  open(state);
  review(state);
  bars[59].low=93.12;
  bars[60].low=92.99;
  bars[61]=minute(f,61,90,89);
  const {row:{point,detail}}=close(state,bars);
  const ai=limits(detail.orders),rules=limits(detail.orders,'rules');
  const fills=ai.filter(o=>o.fill), canceled=ai.filter(o=>o.status==='canceled');
  assert.deepEqual([...new Set(fills.map(o=>o.fill.at))],[bars[59].at,bars[60].at]);
  assert(fills.every(o=>o.fill.price===o.price));
  assert(canceled.length>0 && canceled.length===detail.decision.canceled);
  assert.equal(total(ai),total(rules));
  assert.equal(total(canceled),detail.shares.rules-detail.shares.ai);
  assert(rules.filter(o=>o.fill.at===bars[61].at).every(o=>o.fill.price===90));
  assert(point.closed && point.reviewed && point.deferred && !point.incomplete);
  assert.equal(point.impact,cents(total(canceled)*(90*1.001-100)));
  assert(canceled.every(o=>!o.fill && o.ifKept.price===90 && o.ifKept.impact<0));
});

test('in-progress and missing pre-decision minutes cannot prematurely confirm a canceled order',()=>{
  const state=startPaper(first);
  open(state);
  review(state);
  const bars=full(state.frame);
  const status=()=>limits(settle(state).row.detail.orders).map(o=>o.status);
  mergeMinutes(state.frame,bars,Date.parse(state.frame.updated));
  assert(status().length && status().every(s=>s==='unknown'));
  bars[60].low=90;
  const next=tick(state.frame,'11:00',at(state.frame,90));
  observe(state,next,bars);
  assert(status().every(s=>s==='filled'));
});

test('only effective decisions suppress purchases, untouched orders have zero measured impact',()=>{
  for(const [verdict,applied] of [['avoid',false],['consider',true],['failed',false],['disabled',false]]) {
    const state=startPaper(first),bars=full(state.frame);
    open(state);
    review(state,verdict,applied);
    bars[80].low=90;
    const {point,detail}=close(state,bars).row;
    assert.equal(point.deferred,false);
    assert.equal(point.impact,null);
    assert.equal(point.equity.rules,point.equity.ai);
    assert(limits(detail.orders).every(o=>o.status==='filled'));
  }
  const state=startPaper(first);
  open(state);
  review(state,'avoid');
  const {point}=close(state,full(state.frame)).row;
  assert(point.deferred);
  assert.equal(point.impact,0);
});

test('attribution compares the AI account to its own morning capital after earlier decisions diverge',()=>{
  const state=startPaper(first),bars=full(state.frame);
  open(state);
  review(state);
  bars[90]=minute(state.frame,90,90);
  const yesterday=close(state,bars);
  assert.notEqual(yesterday.row.detail.cash.ai,yesterday.row.detail.cash.rules);
  const today=carry(yesterday,second),prices=full(today.frame);
  open(today,100,{[first]:{low:90}});
  const baseline=structuredClone(today);
  review(today,'avoid',true,0);
  prices[60]=minute(today.frame,60,85);
  prices.at(-1).close=prices.at(-1).low=80;
  const {point,detail}=close(today,prices).row;
  const withoutVeto=close(baseline,prices).row.point;
  const avoided=total(limits(detail.orders).filter(o=>o.status==='canceled'));
  assert(avoided>0);
  assert.equal(point.impact,cents(avoided*(85*1.001-80)));
  assert(Math.abs(point.impact-(point.equity.ai-withoutVeto.equity.ai))<.011);
  assert.notEqual(point.impact,cents(point.equity.ai-point.equity.rules));
});

test('missing minutes and skipped sessions prevent attribution until coverage is complete',()=>{
  const state=startPaper(first),bars=full(state.frame);
  open(state);
  review(state);
  bars[75].low=90;
  const {point,detail}=close(state,bars.filter((_,i)=>i!==75)).row;
  assert(point.incomplete);
  assert.equal(point.impact,null);
  assert(limits(detail.orders,'rules').every(o=>o.status==='unknown'));
  mergeMinutes(state.frame,[bars[75]],Date.parse(state.frame.end));
  const repaired=settle(state).row.point;
  assert(!repaired.incomplete && repaired.impact<0);
  assert.equal(newSession(first,'2026-12-11').skippedDays,0);
  const later=carry(settle(state),'2026-12-16');
  assert.equal(later.frame.skippedDays,1);
  open(later);
  review(later);
  const prices=full(later.frame);
  prices[80].low=80;
  const afterGap=close(later,prices).row.point;
  assert(afterGap.deferred && afterGap.incomplete);
  assert.equal(afterGap.impact,null);
});

test('gap exits preserve originating lots, keep the core, and release proceeds only on the settlement day',()=>{
  // The Monday after Friday 9 October is an equities trading day but a settlement holiday.
  const friday='2026-10-09',monday='2026-10-12',tuesday='2026-10-13';
  const older='2026-10-07',recent='2026-10-08';
  const state=startPaper(older);
  state.frame=newSession(friday);
  const buy=(id,day,price,shares,note)=>({id,at:marketTime(day,10),kind:'buy',price,shares,fee:price*shares*.001,note});
  state.ledger.hold.push(buy('hold',older,100,99,'[底仓]'));
  for(const account of ['rules','ai']) state.ledger[account].push(
    buy('core',older,100,9,'[底仓]'),buy('old',older,80,80,'[1档]'),buy('new',recent,70,38,'[1档]'));
  open(state,100,{[recent]:{high:110,low:70}});
  const bars=full(state.frame);
  bars[3]=minute(state.frame,3,99);
  const sold=close(state,bars);
  const exit=sold.row.detail.orders.find(o=>o.account==='ai' && o.side==='sell');
  assert.equal(exit.kind,'market');
  assert.equal(exit.price,106.7);
  assert.equal(exit.fill.price,99);
  assert.equal(exit.shares,80);
  assert.equal(sold.ledger.ai.at(-1).exitDay,older);
  assert.equal(sold.row.detail.shares.ai,47);
  assert.equal(sold.row.detail.cash.ai,7942.12);

  const next=carry(sold,monday);
  open(next);
  const secondBars=full(next.frame);
  secondBars[20]=minute(next.frame,20,97);
  const triggered=close(next,secondBars);
  const stop=triggered.row.detail.orders.find(o=>o.account==='ai' && o.side==='sell');
  assert.equal(triggered.row.detail.signals[1].available,30.04);
  assert.equal(limits(triggered.row.detail.orders).length,0);
  assert.equal(stop.kind,'stop');
  assert.equal(stop.price,98.94);
  assert.equal(stop.fill.price,97);
  assert.equal(stop.shares,38);
  assert.equal(triggered.ledger.ai.at(-1).exitDay,recent);
  assert.equal(triggered.row.detail.shares.ai,9);
  const ready=carry(triggered,tuesday);
  open(ready);
  assert(Math.abs(ready.frame.signals[1].available-triggered.row.detail.cash.ai)<.011);
  assert(limits(ready.frame.tickets).length>0);
});

test('new experiment uses Schwab prior days and the first full minute only, then carries an independent book',()=>{
  const state=startPaper(first), f=state.frame;
  const start=tick(f,'09:32',at(f,2)+3000);
  start.tqqq.dailySource='Schwab';
  observe(state,start,[]);
  const pending=settle(state).row.point.lab;
  assert.equal(pending.fill,null);
  assert.equal(pending.book.passive.shares,0);
  const bars=full(f);
  bars[2]=minute(f,2,50);
  const missing=close(state,bars.filter((_,i)=>i!==3)).row.point.lab;
  assert.equal(missing.incomplete,true);
  assert.equal(missing.book.passive.shares,0);
  mergeMinutes(f,bars,Date.parse(f.end));
  const result=settle(state);
  const entry=result.row.point.lab;
  assert.equal(entry.fill,100);
  assert.equal(entry.book.passive.shares,99);
  assert.deepEqual(entry,settle(state).row.point.lab);
  const next={...carry(result,second),lab:entry.book};
  const opening=tick(next.frame,'09:32',at(next.frame,2)+3000);
  opening.tqqq.dailySource='Schwab';
  observe(next,opening,[]);
  const p=close(next,full(next.frame,110)).row.point.lab;
  assert.equal(p.delta.passive,0);
  assert.equal(p.equity.passive,10980.1);
});

const entry=(kind,id,day,shares,price,note='')=>({
  kind,id,at:marketTime(day,10),symbol:'TQQQ',shares,price,fee:0,note
});
const seed=()=>({at:marketTime(first,10,15),cash:237.97,shares:10,price:100,entries:[
  entry('buy','private-old','2026-12-07',3,50,'private note'),
  entry('sell','private-sale','2026-12-08',3,51),
  entry('buy','private-held','2026-12-09',10,80),
]});

test('reconciled seed stores only open sleeves, preserving the historical basis and applying a split once',()=>{
  const raw=seed();
  raw.entries.at(-1).shares=5;
  raw.entries.at(-1).price=160;
  raw.splits=[{at:marketTime(first,0),ratio:2}];
  assert.ok(validateSeed(raw));
  const compact=compactSeed(raw);
  assert.ok(!JSON.stringify(compact).includes('private'));
  assert.ok(compact.entries.every(e=>e.kind==='buy' && e.tradeDate==='2026-12-09'));
  assert.equal(compact.entries.find(e=>e.note==='[底仓]').shares,.5);
  assert.equal(compact.entries.reduce((n,e)=>n+e.amount,0),800);
  assert.deepEqual(compactSeed(compact),compact);
  for(const change of [{cash:-1},{price:NaN},{shares:11},{entries:[]},{splits:[]},{at:'invalid'},
      {entries:raw.entries.map(e=>({...e,id:'duplicate'}))}]){
    assert.equal(validateSeed({...raw,...change}),false);
    assert.throws(()=>startPaper(first,{...raw,...change}));
  }
  const state=startPaper(first,compact),f=state.frame;
  const t=tick(f,'m-10:15',Date.parse(raw.at),100,{},raw.splits);
  t.tqqq.dailySource='Schwab';
  assert.ok(observe(state,t,full(f)));
  const {point,detail}=settle(state).row;
  assert.deepEqual(detail.shares,{hold:10,rules:10,ai:10});
  assert.deepEqual(detail.cash,{hold:237.97,rules:237.97,ai:237.97});
  assert.equal(point.splitRatio,1);
  assert.equal(point.lab.book.passive.shares,10);
  assert.equal(point.lab.initial,1237.97);
  assert.equal(point.equity.rules,1237.97);
});

test('midday seed ignores pre-seed dips and partial candles, sells just the rolling shares on a new stop',()=>{
  const raw={...seed(),at:iso(Date.parse(marketTime(first,10,15))+20000)};
  const state=startPaper(first,raw),f=state.frame,bars=full(f);
  bars[40].low=bars[45].low=60;
  bars[47]=minute(f,47,97);
  const before=tick(f,'10:00',at(f,30));
  assert.equal(observe(state,before,bars),false);
  const update=(i,price=100)=>{
    const t=tick(f,'m-10:'+(i-30),at(f,i)+20000,price);
    t.tqqq.dailySource='Schwab';
    assert.ok(observe(state,t,bars));
    return settle(state).row;
  };
  const start=update(45);
  assert.equal(start.bars.length,0);
  assert.equal(start.point.incomplete,false);
  assert.ok(labKeys.every(k=>start.point.lab.book[k].shares===10 && start.point.lab.book[k].cash===237.97));
  assert.equal(start.detail.orders.some(o=>o.account==='hold' || o.kind==='core'),false);
  const orders=structuredClone(f.tickets);
  const pending=update(47);
  assert.equal(pending.bars.length,1);
  assert.equal(pending.point.lab.fill,100);
  assert.deepEqual(pending.detail.shares,{hold:10,rules:10,ai:10});
  const sold=update(48,97);
  assert.deepEqual(f.tickets,orders);
  assert.deepEqual(sold.detail.shares,{hold:10,rules:1,ai:1});
  assert.deepEqual(sold.point.trades,{hold:0,rules:1,ai:1});
  assert.equal(sold.detail.orders.find(o=>o.side==='sell').fill.at,bars[47].at);
  assert.equal(sold.detail.cash.ai,cents(237.97+97*9*.999));
  assert.equal(sold.point.lab.equity.passive,sold.point.equity.hold);
  const stats=labStats([sold.point.lab]);
  assert.equal(stats.passive.trades,0);
  assert.equal(stats.passive.gain,100*(1207.97/1237.97-1));
  assert.equal(stats.passive.drawdown,stats.passive.gain);
  assert.equal(stats.trend.trades,1);
  const again=update(49,97);
  assert.deepEqual(again.detail.shares,sold.detail.shares);
  assert.deepEqual(again.detail.cash,sold.detail.cash);
});

test('cash-only snapshots keep the hold benchmark in cash and exclude unsettled proceeds',()=>{
  const raw={...seed(),shares:0,cash:1000,entries:[
    entry('buy','b','2026-12-11',10,80),entry('sell','s',first,10,100)
  ]};
  const compact=compactSeed(raw);
  assert.equal(compact.entries.length,0);
  assert.equal(compact.pending,1000);
  const state=startPaper(first,compact),f=state.frame;
  const t=tick(f,'m-10:15',Date.parse(raw.at));
  t.tqqq.dailySource='Schwab';
  observe(state,t,[]);
  const result=close(state,full(f,90));
  const {point,detail}=result.row;
  assert.equal(detail.orders.length,0);
  assert.equal(detail.signals[0].available,0);
  assert.ok(labKeys.every(k=>point.lab.book[k].shares===0));
  assert.equal(point.equity.hold,1000);
  const next={...carry(result,second),origin:state.origin,lab:point.lab.book};
  const nextTick=tick(next.frame,'m-09:32',at(next.frame,2));
  nextTick.tqqq.dailySource='Schwab';
  observe(next,nextTick,[]);
  const tomorrow=close(next,full(next.frame,90)).row;
  assert.equal(tomorrow.point.equity.hold,1000);
  assert.equal(tomorrow.detail.signals[0].available,900);
  assert.ok(tomorrow.detail.shares.rules>0);
  assert.ok(tomorrow.point.lab.book.volatility.shares>0);
});

test('minute sampling that wins a race with the AI review cannot erase the verdict or rewrite settled orders',()=>{
  const state=startPaper(first),f=state.frame,bars=full(f);
  open(state);
  bars[59].low=93.12;
  bars[62].low=90;
  assert.ok(observe(state,tick(f,'m-10:30',at(f,60)+5000),bars));
  const review=tick(f,'10:30',at(f,60)+1000,2);
  review.now=at(f,60)+15000;
  review.decision={at:iso(review.now),verdict:'avoid',reason:'',model:'mock',applied:true,canceled:0};
  assert.ok(observe(state,review,bars));
  assert.equal(observe(state,review,bars),false);
  assert.equal(settle(state).row.point.price,100);
  const {point,detail}=close(state,bars).row;
  assert.ok(point.reviewed && point.deferred);
  assert.ok(limits(detail.orders).some(o=>o.fill?.at===bars[59].at));
  assert.equal(limits(detail.orders).some(o=>o.fill?.at===bars[62].at),false);
  assert.ok(limits(detail.orders,'rules').some(o=>o.fill?.at===bars[62].at));
});
