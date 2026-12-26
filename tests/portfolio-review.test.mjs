import assert from 'node:assert/strict';
import test from 'node:test';
import { history, periods, saleResults, tradeDay, value } from '../src/portfolio.ts';
import { isTradingDay, nextDay } from '../src/ai/market-session.ts';
import { earlyClose, marketTime } from '../src/ai/market-clock.mjs';
import { portfolioStats } from '../src/lib/portfolio-stats.ts';
import { commonRisk, portfolioRisk, readNotes, reviewPeriod, tradeStats, weeklyReport, writeNotes } from '../src/lib/portfolio-review.ts';
import { dayReceipts, matchReceipt } from '../src/ai/broker-orders.ts';

const stamp=(day,time='15:00')=>'2026-01-'+String(day).padStart(2,'0')+'T'+time+':00Z';
const entry=(day,kind,price,shares,extra={})=>({at:stamp(day,'14:30'),id:String(day),kind,price,shares,fee:0,note:'',...extra});
const quote=(day,price,marks=[],extra={})=>({at:stamp(day),source:'test',splits:[],price,
  marks:marks.map(([date,p])=>({at:stamp(date),price:p})),...extra});
const near=(a,b)=>assert(Math.abs(a-b)<1e-9,a+' ≠ '+b);

test('a Beijing midnight between buy and first close keeps one New York trading day',()=>{
  const entries=[entry(7,'buy',10,10,{at:'2026-12-07T15:00:00Z'})];
  const m={...quote(7,11),at:'2026-12-07T21:00:00Z',dailySource:'Schwab'};
  const {points,daily,b}=portfolioStats(entries,m);
  assert.equal(b.total,10);
  assert.equal(daily.pnl,10);
  assert.deepEqual(points.map(p=>[p.day,p.total]),[['2026-12-07',10]]);
  for(const kind of ['day','week','month','year']){
    const p=periods(points,kind,entries)[0];
    assert.equal(p.complete,true);
    assert.equal(p.pnl,10);
    assert.equal(p.rate,10);
  }
});

test('morning buys across daylight saving time use the same session close throughout the curve and calendar',()=>{
  const buys=['2026-10-29','2026-10-30','2026-11-05','2026-11-25'];
  const entries=buys.map((day,i)=>entry(i,'buy',10,1,{at:marketTime(day,10)}));
  const marks=[],days=[];
  for(let day=buys[0];day<='2026-11-27';day=nextDay(day)){
    if(!isTradingDay(day))continue;
    days.push(day);
    marks.push({at:marketTime(day,earlyClose(day)?13:16),price:11});
  }
  const market={...marks.at(-1),marks,splits:[],source:'Schwab',dailySource:'Schwab'};
  const stats=portfolioStats(entries,market);
  assert.deepEqual(stats.curve.map(p=>p.day),days);
  assert.deepEqual(stats.curve.map(p=>p.n),days.map(day=>buys.filter(d=>d<=day).length));
  const daily=periods(stats.points,'day',entries);
  assert.deepEqual(daily.map(row=>row.key),days);
  assert.ok(daily.every(row=>row.complete && row.pnl===(buys.includes(row.key)?1:0)));
  assert.equal(stats.points.at(-1).at,'2026-11-27T18:00:00.000Z');
  assert.equal(stats.points.some(p=>p.day==='2026-11-26'),false);
});

test('late US fills, calendar detail and year-to-date returns share the same year boundary',()=>{
  const entries=[
    entry(1,'buy',10,10,{at:'2025-12-30T19:30:00Z'}),
    entry(2,'sell',15,5,{at:'2025-12-31T20:30:00Z',fee:1}),
  ];
  const marks=[{at:'2025-12-30T21:00:00Z',price:11},{at:'2025-12-31T21:00:00Z',price:12},
    {at:'2026-01-02T21:00:00Z',price:13}];
  const {points,sales}=portfolioStats(entries,{...marks.at(-1),marks,splits:[],source:'Schwab'});
  assert.deepEqual(points.map(p=>[p.day,p.total]),[['2025-12-30',10],['2025-12-31',34],['2026-01-02',39]]);
  assert.deepEqual(periods(points,'year',entries).map(p=>[p.key,p.pnl,p.complete]),[['2025',34,true],['2026',5,true]]);
  const detail=reviewPeriod(entries,sales,'2025-12-31','2025-12-31');
  assert.deepEqual(detail.rows,[entries[1]]);
  assert.equal(detail.realized,24);
  assert.equal(detail.fees,1);
  assert.equal(reviewPeriod(entries,sales,'2026-01-01','2026-01-02').rows.length,0);
  const dated={...entries[1],tradeDate:'2025-12-30',datePrecision:'day'};
  assert.equal(tradeDay(dated),'2025-12-30');
  assert.deepEqual(reviewPeriod([dated],[],'2025-12-30','2025-12-30').rows,[dated]);
});

test('the completed session close anchors history even when a later after-hours tick is available',()=>{
  const entries=[entry(7,'buy',10,10,{at:'2026-12-07T15:00:00Z'})];
  const marks=[{at:'2026-12-07T21:00:00Z',price:12}];
  const q={source:'Schwab',dailySource:'Schwab',at:'2026-12-08T00:30:00Z',price:15,marks,splits:[]};
  const report=portfolioStats(entries,q);
  assert.deepEqual(report.points.map(p=>[p.day,p.total]),[['2026-12-07',20]]);
  assert.equal(report.daily.pnl,20);
  assert.equal(report.b.total,50);
});

test('a trade after the bell needs a later quote, but a dividend still uses the official close',()=>{
  const buy=entry(7,'buy',10,10,{at:'2026-12-07T15:00:00Z'});
  const sale=entry(7,'sell',13,5,{at:'2026-12-07T22:00:00Z',id:'sale'});
  const income=entry(7,'income',3,0,{at:sale.at,id:'income'});
  const marks=[{at:'2026-12-07T21:00:00Z',price:12}];
  const q={source:'Schwab',dailySource:'Schwab',...marks[0],marks,splits:[]};
  const late={...q,at:'2026-12-07T22:05:00Z',price:15};
  const ledger=[buy,sale];
  assert.equal(portfolioStats(ledger,q).points[0].total,null);
  const repriced=portfolioStats(ledger,late);
  assert.equal(repriced.points[0].total,40);
  assert.deepEqual(repriced.points,portfolioStats([...ledger],late).points);
  assert.equal(portfolioStats([buy,income],late).points[0].total,23);
});

test('a date-only fill on an early close uses the 13:00 Eastern bar without changing the original record',()=>{
  const trade=entry(1,'buy',10,10,{at:'2026-12-24T21:00:00Z',tradeDate:'2026-12-24',datePrecision:'day'});
  const marks=[{at:'2026-12-24T18:00:00.000Z',price:12}];
  const q={source:'Schwab',dailySource:'Schwab',at:'2026-12-24T21:00:00Z',price:15,marks,splits:[]};
  const {points,daily}=portfolioStats([trade],q);
  assert.deepEqual(points.map(p=>[p.day,p.at,p.total]),[['2026-12-24',marks[0].at,20]]);
  assert.equal(daily.pnl,20);
  assert.equal(portfolioStats([trade],{...q,...marks[0]}).b.total,20);
  assert.equal(trade.at,'2026-12-24T21:00:00Z');
});

test('rolling forward from an intraday tick rebuilds missing closes and backfilling them restores the daily return',()=>{
  const entries=[entry(1,'buy',10,10,{at:'2026-12-04T20:30:00Z'})];
  const marks=[{at:'2026-12-04T21:00:00Z',price:10}];
  const q={source:'Schwab',dailySource:'Schwab',at:'2026-12-07T18:00:00Z',price:13,marks,splits:[]};
  assert.deepEqual(portfolioStats(entries,q).curve.map(p=>p.n),[0,30]);
  const later={...q,at:'2026-12-09T18:00:00Z',price:16};
  const missed=portfolioStats(entries,later);
  assert.deepEqual(missed.points,portfolioStats([...entries],later).points);
  assert.deepEqual(missed.curve.map(p=>p.n),[0,null,null,60]);
  assert.equal(missed.daily,null);
  const complete=portfolioStats(entries,{...later,marks:[...marks,
    {at:'2026-12-07T21:00:00Z',price:12},{at:'2026-12-08T21:00:00Z',price:14}]});
  assert.deepEqual(complete.curve.map(p=>p.n),[0,20,40,60]);
  assert.equal(complete.daily.pnl,20);
});

test('a missing held Schwab close is neither a flat day nor a gain the following day',()=>{
  const entries=[entry(7,'buy',10,10,{at:'2026-12-07T15:00:00Z',symbol:'QQQ'})];
  const close=(d,price)=>({at:'2026-12-0'+d+'T21:00:00Z',price});
  const q=(marks)=>({...marks.at(-1),marks,dailySource:'Schwab',source:'嘉信历史收盘',splits:[]});
  const benchmark=q([close(7,12),close(8,13),close(9,14)]);
  const held=q([close(7,10),close(9,16)]);
  const report=portfolioStats(entries,{...benchmark,assets:{QQQ:held}});
  assert.deepEqual(report.points.map(p=>p.total),[0,null,60]);
  assert.ok(report.points[1].gapReason);
  assert.deepEqual(report.curve.map(p=>[p.day,p.n]),[['2026-12-07',0],['2026-12-08',null],['2026-12-09',60]]);
  assert.equal(report.daily,null);
  assert.deepEqual(periods(report.points,'day',entries).slice(-2).map(p=>p.complete),[false,false]);
  assert.equal(periods(report.points,'week',entries).at(-1).pnl,60);
  const stale={...benchmark,assets:{QQQ:{...q([close(7,10)]),price:15,at:'2026-12-09T20:59:59Z'}}};
  assert.equal(portfolioStats(entries,stale).b.total,null);
  const manual={...stale,assets:{QQQ:{...stale.assets.QQQ,source:'Manual quote'}}};
  assert.equal(portfolioStats(entries,manual).b.total,50);
});

test('live portfolio allows asynchronous ticks but rejects missing or outdated holding prices',()=>{
  const entries=[entry(5,'buy',10,10,{symbol:'AAA'})];
  const live={...quote(6,11),source:'嘉信实时'};
  const held={...live,price:12};
  for(const [time,expected] of [['14:59',20],['14:57',null]]){
    const result=portfolioStats(entries,{...live,assets:{AAA:{...held,at:stamp(6,time)}}});
    assert.equal(result.b.total,expected);
    assert.equal(result.points.at(-1).total,expected);
  }
  assert.equal(portfolioStats(entries,live).b.total,null);
});

test('a market-wide missing close blocks a daily gain, but not the full week',()=>{
  const entries=[entry(7,'buy',10,10,{at:'2026-12-07T15:00:00Z'})];
  const q={dailySource:'Schwab',source:'嘉信实时',splits:[],at:'2026-12-09T21:00:00Z',price:16,
    marks:[{at:'2026-12-07T21:00:00Z',price:10}]};
  for(const at of ['2026-12-09T15:00:00Z',q.at]){
    const {points,daily}=portfolioStats(entries,{...q,at});
    assert.deepEqual(points.map(p=>[p.day,p.total]),[['2026-12-07',0],['2026-12-08',null],['2026-12-09',60]]);
    assert.ok(points[1].gapReason);
    assert.equal(daily,null);
    assert.equal(periods(points,'day',entries).at(-1).pnl,null);
    assert.equal(periods(points,'week',entries).at(-1).pnl,60);
  }
  const backfill=portfolioStats(entries,{...q,marks:[...q.marks,{at:'2026-12-08T21:00:00Z',price:14}]});
  assert.deepEqual(backfill.curve.map(p=>p.n),[0,40,60]);
  assert.ok(backfill.points.every(p=>!p.gapReason));
  assert.equal(backfill.daily.pnl,20);
});

test('a valid prior early close covers a market holiday and weekend',()=>{
  const entries=[entry(7,'buy',10,10,{at:'2026-12-24T15:00:00Z'})];
  const q={dailySource:'Schwab',source:'嘉信实时',splits:[],at:'2026-12-28T21:00:00Z',price:16,
    marks:[{at:'2026-12-24T18:00:00Z',price:10}]};
  assert.equal(portfolioStats(entries,q).daily.pnl,60);
});

test('never treat an unpriced previous position as a zero opening valuation',()=>{
  const entries=[entry(5,'buy',10,10),entry(5,'buy',50,1,{symbol:'QQQ',id:'b'})];
  const m=quote(6,13,[[5,12]],{assets:{QQQ:quote(6,50)}});
  const first=portfolioStats(entries,m);
  assert.equal(first.b.total,30);
  assert.equal(first.daily,null);
  const gap=periods(first.points,'day',entries).at(-1);
  assert.deepEqual(gap,{key:'2026-01-06',complete:false,pnl:null,rate:null});
  const restored=portfolioStats(entries,{...m,assets:{QQQ:quote(6,50,[[5,50]])}});
  assert.equal(restored.daily.pnl,10);
  near(restored.daily.rate,10/170*100);
});

test('shared curve, year, day and sale accounting include events after the final quote',()=>{
  const rows=[entry(5,'buy',10,10),entry(6,'sell',15,10)];
  const m=quote(5,11);
  const report=portfolioStats(rows,m);
  assert.equal(report.b.total,50);
  assert.equal(report.curve.at(-1).n,50);
  assert.equal(periods(report.points,'year',rows)[0].pnl,50);
  assert.equal(report.daily.pnl,40);
  assert.equal(report.peaks.realized.amount,50);
  const partial=portfolioStats([rows[0],entry(6,'sell',15,5)],m);
  assert.equal(partial.curve.at(-1).n,null);
  assert.equal(partial.daily,null);
  assert.equal(partial.peaks.realized.amount,25);
  const combined=portfolioStats([...rows,entry(7,'income',7,0)],m);
  assert.equal(combined.curve.at(-1).n,57);
  assert.equal(combined.daily.pnl,7);
  const split=portfolioStats([rows[0],entry(7,'sell',7,20)],null,[{at:stamp(6),ratio:2}]);
  assert.equal(split.b.total,40);
  assert.equal(split.sales[0].profit,40);
  const unpriced=portfolioStats([rows[0]],{...m,splits:[{at:stamp(6),ratio:2}]});
  assert.equal(unpriced.b.total,null);
  assert.equal(unpriced.curve.at(-1).n,null);
});

test('replay is incremental on ticks and agrees with single valuations after backfill, splits and late quotes',()=>{
  const entries=[entry(2,'cash',1000,0),entry(3,'buy',10,4),entry(4,'buy',30,1,{symbol:'AAA'}),
    entry(5,'sell',15,1,{fee:1}),entry(6,'cash-out',150,0),entry(7,'dividend',1,0)];
  const m=quote(8,20,[[3,11],[4,13],[5,15],[6,17],[7,16]],{assets:{AAA:quote(8,35,[[4,31],[5,30],[7,32]])}});
  const a=history(entries,m);
  const changed=history(entries,{...m,price:18});
  assert.equal(a[1],changed[1]);
  assert.equal(a.at(-1).total-changed.at(-1).total,6);
  for(const market of [{...m,at:stamp(9)}, {...m,price:16,at:stamp(7,'14:55')},
    {...m,splits:[{at:stamp(6),ratio:2}]},
    {...m,assets:{AAA:quote(8,35,[[4,32],[5,32],[7,34]])}}]){
    const points=history(entries,market);
    assert.deepEqual(points,history([...entries],market));
    for(const {at,day,...p} of points)assert.deepEqual(p,value(entries,market,null,Date.parse(at)),day);
  }
});

test('weighted selling age and costs include partial sales, fees and splits',()=>{
  const entries=[entry(3,'buy',80,1),entry(5,'buy',120,3),entry(6,'split',2,1),
    entry(7,'sell',60,4,{fee:1}),entry(8,'sell',50,2),entry(9,'sell',55,2,{fee:1})];
  const sales=saleResults(entries,null);
  assert.deepEqual(sales.map(t=>t.profit),[19,-10,-1]);
  assert.deepEqual(sales.map(t=>t.daysHeld),[2.5,3.5,4.5]);
  const stats=tradeStats(sales);
  assert.equal(stats.worst,2);
  assert.equal(stats.avgDays,3.5);
  near(stats.winRate,100/3);
  near(stats.payoff,19/5.5);
  assert.equal(tradeStats([]).payoff,null);
  const recent=reviewPeriod(entries,sales,'2026-01-08','2026-01-09');
  assert.equal(recent.realized,-11);
  assert.equal(recent.fees,1);
});

test('New York weekly summary separates realized, unrealized, fees and adjustments',()=>{
  const rows=[entry(2,'cash',500,0),entry(3,'buy',10,10),entry(5,'sell',15,5,{fee:1}),
    entry(6,'income',-2,0),entry(7,'dividend',10,0,{fee:2})];
  const stats=portfolioStats(rows,quote(8,13,[[3,12],[5,12],[6,12]]));
  const week=weeklyReport(rows,stats.sales,stats.points,'2026-01-08');
  assert.equal(week.start,'2026-01-05');
  assert.equal(week.end,'2026-01-11');
  assert.equal(week.realized,24);
  assert.equal(week.change,-5);
  assert.equal(week.income,6);
  assert.equal(week.pnl,25);
  assert.equal(week.fees,3);
});

test('withdrawals do not create drawdowns and recovery uses the previous peak',()=>{
  const rows=[entry(2,'cash',200,0),entry(3,'buy',10,10),entry(4,'cash-out',100,0)];
  const stats=portfolioStats(rows,quote(7,10,[[3,10],[4,10],[5,8],[6,9]]));
  const {risk,usage}=portfolioRisk(stats.points);
  near(risk.worst,-20);
  assert.equal(risk.peak,'2026-01-04');
  assert.equal(risk.trough,'2026-01-05');
  assert.equal(risk.recovered,'2026-01-07');
  assert.equal(risk.days,3);
  assert.equal(risk.current,0);
  assert.equal(usage[0].n,50);
  assert.equal(usage[1].n,100);
  assert.equal(portfolioRisk([{...stats.points[0],totalAssets:null}]).risk,null);
});

test('paper comparison uses a shared set of unambiguous New York closes only',()=>{
  const points=[5,6,7,8].map((n,i)=>({at:stamp(n,n===7?'19:30':'21:00'),totalAssets:100-i*5,total:-i*5,deposits:100}));
  const paper=[5,6,7,8].map((n,i)=>({day:stamp(n).slice(0,10),closed:true,incomplete:n===6,equity:{hold:100,rules:100-2*i,ai:100+i}}));
  const result=commonRisk(points,paper);
  assert.equal(result.count,2);
  near(result.live,-15);
  near(result.simulated[1].worst,-6);
  assert.equal(commonRisk(points,paper.slice(0,3)),null);
});

test('journal preserves legacy text and independent daily drafts, pruning empty dates',()=>{
  const legacy='完整原笔记\n<script></script>';
  assert.equal(writeNotes(readNotes(legacy)),legacy);
  const data={all:legacy,'2026-01-04':'平仓','2026-01-05':'开仓'};
  assert.deepEqual(readNotes(writeNotes({...data,'2026-01-06':''})),data);
  const malformed='ETHAN-JOURNAL/1\nnot JSON';
  assert.equal(readNotes(malformed).all,malformed);
  assert.equal(readNotes(writeNotes({all:malformed})).all,malformed);
});

test('matched fills require complete, unique execution legs and fresh broker confirmation',()=>{
  const now=Date.parse(stamp(5)),plan={day:'2026-01-05',asOf:stamp(5,'14:30'),expiresAt:stamp(5,'14:40')};
  const order={id:'buy-5500',price:55,shares:5,side:'buy'};
  const legs=[{quantity:2,price:54.8},{quantity:3,price:54.9}];
  const row={orderId:12,session:'NORMAL',duration:'DAY',orderStrategyType:'SINGLE',orderType:'LIMIT',price:55,
    enteredTime:stamp(5,'14:33'),status:'FILLED',filledQuantity:5,
    orderLegCollection:[{instrument:{symbol:'TQQQ',assetType:'EQUITY'},quantity:5,instruction:'BUY'}],
    orderActivityCollection:[{activityType:'EXECUTION',executionType:'FILL',executionLegs:legs}]};
  const check=(...rows)=>matchReceipt(plan,order,dayReceipts(rows,now),now).execution;
  near(check(row).price,54.86);
  assert.equal(check(row).shares,5);
  assert.equal(check({...row,filledQuantity:4}),undefined);
  assert.equal(check({...row,orderActivityCollection:undefined}),undefined);
  assert.equal(check({...row,orderActivityCollection:[...row.orderActivityCollection,{activityType:'EXECUTION',executionType:'CORRECTION'}]}),undefined);
  assert.equal(check({...row,orderId:13},row),undefined);
  assert.equal(matchReceipt(plan,order,dayReceipts([row],now),now+720001).execution,undefined);
});
