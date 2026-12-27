import test from 'node:test';
import assert from 'node:assert/strict';
import { marketTime } from '../src/ai/market-clock.mjs';
import { portfolioStats } from '../src/lib/portfolio-stats.ts';
import { investmentReport } from '../src/lib/portfolio-report.ts';
import { capitalHistory, fundingLedger, monthlyActivity, reportHighlights, tradingBehavior } from '../src/lib/portfolio-analytics.ts';

const day=n=>'2026-01-'+String(n).padStart(2,'0');
const entry=(id,date,kind,price,extras={})=>({
  id:String(id),kind,price,shares:0,fee:0,at:marketTime(date,10),note:'',...extras,
});
const quote=(date,price,hour=16)=>({price,at:marketTime(date,hour)});
const feed=marks=>({marks,...marks.at(-1),source:'Schwab',dailySource:'Schwab',splits:[]});
const near=(n,want)=>assert.ok(typeof n==='number'&&Math.abs(n-want)<1e-8,n+' vs '+want);

test('monthly cash totals reconcile with book cash including explicit broker amounts and unclassified income',()=>{
  const entries=[
    entry(1,day(5),'cash',1000),entry(2,day(5),'buy',100,{shares:2,amount:201.01,fee:1}),
    entry(3,day(6),'sell',103,{shares:1,fee:.25}),entry(4,day(6),'dividend',5,{fee:.5}),
    entry(5,day(6),'income',1,{note:'分红'}),entry(6,day(7),'income',6,{note:'利息'}),
    entry(7,day(7),'income',-4,{note:'融资利息'}),entry(8,day(8),'income',-2,{note:'嘉信现金调账'}),
    entry(9,day(8),'income',-1,{note:'分红或利息'}),entry(10,day(8),'income',2,{note:'可能是分红'}),
    entry(11,'2026-02-06','cash-out',100),entry(12,'2026-02-07','split',2,{shares:1}),
  ];
  const ledger=fundingLedger(entries);
  near(ledger.cashChange,portfolioStats(entries,null).b.cash);
  near(ledger.fees,1.75);
  near(ledger.net,900);
  near(ledger.recovery,10);
  assert.deepEqual(ledger.months.map(m=>m.month),['2026-02','2026-01']);
  const [feb,jan]=ledger.months;
  near(feb.cashChange,-100);
  assert.equal(feb.transactions,1);
  near(jan.dividends,5.5);
  near(jan.interest,6);
  near(jan.margin,-4);
  near(jan.adjustment,-2);
  near(jan.unknown,1);
  assert.equal(jan.unclassified,2);
  near(jan.cashChange+feb.cashChange,ledger.cashChange);
});

test('funding history includes same-day net transfers and weekends without inventing marks or zero capital',()=>{
  const entries=[entry(1,day(5),'cash',500),entry(2,day(5),'cash-out',50),
    entry(3,day(6),'cash',50),entry(4,day(10),'cash-out',100)];
  const {transfers}=fundingLedger(entries);
  const {points}=portfolioStats(entries,feed([quote(day(5),100),quote(day(6),104)]));
  const result=capitalHistory(points,transfers);
  assert.deepEqual(result.invested,[{day:day(5),n:450},{day:day(6),n:500},{day:day(10),n:400}]);
  assert.deepEqual(result.profit.map(p=>p.n),[0,0]);
  assert.deepEqual(result.assets.map(p=>p.n),[450,500]);
  assert.deepEqual(capitalHistory(points,new Map()).invested,[]);
  assert.equal(fundingLedger([]).recovery,null);
  assert.equal(capitalHistory([],new Map()).averageUsage,null);
});

test('capital utilization counts completed funded observations, respects short sessions and skips missing quotes',()=>{
  const d='2026-12-24';
  const p=(day,hour,totalAssets,marketValue)=>({day,at:marketTime(day,hour),totalAssets,marketValue,shares:marketValue===0?0:1});
  const {observed,idle,averageUsage}=capitalHistory([
    p('2026-12-18',16,100,50),p('2026-12-19',16,100,0),p('2026-12-21',16,0,0),
    p('2026-12-22',16,null,null),p('2026-12-23',16,100,150),p(d,13,200,0),
    p('2026-12-25',16,100,0),p('2026-12-28',12,100,0),
  ],new Map());
  assert.equal(observed,3);
  assert.equal(idle,1);
  near(averageUsage,200/3);
});

test('sale groups use weighted holding times, ET sessions, unknown broker dates and uninterrupted win/loss streaks',()=>{
  const sale=(id,date,h,minute,profit,daysHeld,extra={})=>({
    entry:entry(id,date,'sell',101,{shares:1,at:marketTime(date,h,minute),...extra}),profit,daysHeld,cost:100,
  });
  const short='2026-12-24';
  const sales=[sale(0,'2025-12-31',11,30,-20,5),sale(1,day(5),9,29,8,.5),sale(2,day(5),9,30,12,1),
    sale(3,day(5),10,30,0,7),sale(4,'2026-07-06',10,20,20,30),
    sale(5,short,12,10,-9,31),sale(6,short,13,0,-3,3),sale(7,short,13,5,8,15),
    sale(8,short,16,0,-2,3,{datePrecision:'day',tradeDate:short})];
  const entries=[entry(10,day(5),'buy',100,{shares:8}),...sales.map(s=>s.entry)];
  const r=tradingBehavior(entries,sales,'2026');
  assert.equal(r.count,8);
  assert.equal(r.best,2);
  assert.equal(r.worst,2);
  near(r.averageGain,12);
  near(r.gainDays,(.5+1+30+15)/4);
  near(r.averageLoss,-14/3);
  near(r.lossDays,37/3);
  assert.deepEqual(r.sessions.map(g=>g.count),[1,2,1,2,1,1]);
  assert.deepEqual(r.holding.map(g=>g.count),[1,3,2,2]);
  assert.deepEqual(r.activity.get('2026-01'),{buys:1,sells:3,profit:20});
  const rows=monthlyActivity(entries,[],'2026',r.activity);
  assert.deepEqual(rows.map(row=>row.key),['2026-12','2026-07','2026-01']);
  assert.equal(rows[0].pnl,null);
  assert.equal(tradingBehavior(entries,sales,'2025').averageGain,null);
  assert.equal(tradingBehavior([],[],'').lossDays,null);
});

test('heatmaps, extremes, and frequency use calendar boundaries and preserve missing observations',()=>{
  const entries=[entry(1,day(5),'cash',500),entry(2,day(5),'buy',100,{shares:2}),
    entry(3,day(8),'cash-out',50),entry(4,day(9),'sell',105,{shares:1,fee:1})];
  const {sales,points}=portfolioStats(entries,feed([quote(day(5),105),quote(day(7),140),quote(day(8),131),quote(day(9),120)]));
  const monthly=investmentReport(entries,sales,points,'2026-01');
  const year=investmentReport(entries,sales,points,'2026');
  const result=reportHighlights(entries,points,monthly,'2026-01');
  assert.deepEqual(result.cells.map(c=>c.pnl),[10,null,null,-18,-38]);
  assert.deepEqual(result.days.high,{key:day(5),pnl:10});
  assert.deepEqual(result.days.low,{key:day(9),pnl:-38});
  assert.deepEqual(result.stocks.high,{key:'TQQQ',pnl:24});
  assert.deepEqual(result.assets.map(p=>p.n),[510,null,580,512,474]);
  assert.deepEqual(reportHighlights(entries,points,year,'2026').cells,[{key:'2026-01',pnl:24}]);
  const {activity}=tradingBehavior(entries,sales,'');
  assert.deepEqual(monthlyActivity(entries,points,'',activity),[{key:'2026-01',buys:1,sells:1,profit:4,pnl:24}]);
});

test('a month begins with the previous close and keeps real zero returns separate from unknown returns',()=>{
  const entries=[entry(1,'2026-01-30','cash',150),entry(2,'2026-01-30','buy',100,{shares:1})];
  const {points,sales}=portfolioStats(entries,feed([quote('2026-01-30',110),quote('2026-02-02',112),quote('2026-02-03',112)]));
  const report=investmentReport(entries,sales,points,'2026-02');
  const h=reportHighlights(entries,points,report,'2026-02');
  assert.deepEqual(h.cells.map(c=>c.pnl),[2,0]);
  const {activity}=tradingBehavior(entries,sales,'');
  assert.deepEqual(monthlyActivity(entries,points,'',activity)[0],{key:'2026-02',buys:0,sells:0,profit:0,pnl:2});
});
