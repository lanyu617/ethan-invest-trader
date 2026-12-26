import assert from 'node:assert/strict';
import test from 'node:test';
import { marketTime, earlyClose } from '../src/ai/market-clock.mjs';
import { portfolioStats } from '../src/lib/portfolio-stats.ts';
import { benchmarkComparison, capitalPeriods, capitalReturn, currentReturn, fundedRate,
  timeWeighted, xirr, yearCurve } from '../src/lib/portfolio-returns.ts';
import { defaultFilters, filterTransactions, investmentReport, reportKeys } from '../src/lib/portfolio-report.ts';

const day=n=>'2026-01-0'+n;
const at=(n,h)=>marketTime(day(n),h);
const entry=(id,n,h,kind,price,shares=0,extra={})=>({id:String(id),at:at(n,h),kind,price,shares,fee:0,note:'',...extra});
const bars=(prices,first=5)=>prices.flatMap((price,i)=>price===null?[]:[{at:at(first+i,16),price}]);
const feed=marks=>({...marks.at(-1),source:'Schwab',dailySource:'Schwab',marks,splits:[]});
const near=(a,b)=>assert.ok(typeof a==='number' && Math.abs(a-b)<1e-7,a+' vs '+b);
const base=[entry(1,5,9,'cash',100),entry(2,5,10,'buy',100,1)];

test('turnover changes historical purchase cost but not account returns or reported P&L',()=>{
  const rows=[...base,entry(3,6,14,'sell',110,1),entry(4,6,15,'buy',110,1)];
  const {points,b}=portfolioStats(rows,feed(bars([100,110,110])));
  near(b.total,10);
  near(currentReturn('nav',rows,points,b,day(7)),10);
  near(currentReturn('twr',rows,points,b,day(7)),10);
  near(currentReturn('cost',rows,points,b,day(7)),10/210*100);
  assert.equal(currentReturn('xirr',rows,points,b,day(7)),null);
  near(capitalPeriods(points,'year',rows)[0].rate,10);
  near(yearCurve(points,rows,'2026','rate').at(-1).n,10);
  near(yearCurve(points,rows,'2026','cost').at(-1).n,10/210*100);
  near(yearCurve(points,rows,'2026','twr').at(-1).n,10);
  near(yearCurve(points,rows,'2026','amount').at(-1).n,10);
});

test('deposits and withdrawals do not turn into gains, TWR chains only fully priced days',()=>{
  const entries=[...base,entry(3,6,9,'cash',90),entry(4,7,15,'cash-out',30)];
  const {points,b}=portfolioStats(entries,feed(bars([110,130,130])));
  near(capitalReturn(undefined,b),30/190*100);
  near(capitalReturn(points[0],points[1]),10);
  near(capitalReturn(points[1],points[2]),0);
  near(timeWeighted(points).at(-1),21);
  const incomplete=portfolioStats(entries,feed(bars([110,null,130])));
  assert.equal(timeWeighted(incomplete.points).at(-1),null);
  assert.equal(capitalPeriods(incomplete.points,'day',entries).at(-1).rate,null);
  near(capitalPeriods(incomplete.points,'year',entries)[0].rate,30/190*100);
  assert.equal(currentReturn('nav',base.slice(1),[],portfolioStats(base.slice(1),null).b,day(5)),null);
});

test('XIRR uses actual dates, including money paid out, and rejects short and ambiguous samples',()=>{
  const from='2025-01-05',to=day(5);
  const row=(day,amount)=>({day,amount});
  near(xirr([row(from,-100),row(to,110)]),10);
  near(xirr([row(to,80),row(from,-100)]),-20);
  near(xirr([row(from,-100),row('2025-07-02',10),row('2025-07-03',-15),row(to,105)]),0);
  near(fundedRate([{...base[0],at:marketTime(from,10)},entry(3,5,11,'cash-out',30)],from,to,80),10);
  assert.equal(xirr([row(from,-100),row('2025-01-12',200)]),null);
  assert.equal(xirr([row(from,-100),row(to,230),row('2027-01-05',-132)]),null);
  assert.equal(xirr([row(from,-100),row(to,0)]),null);
  assert.equal(fundedRate(base,from,to,null),null);
});

test('annual and monthly attribution agree with actual P&L, including a closed security and account income',()=>{
  const entries=[...base,entry(3,5,11,'buy',10,2,{symbol:'QQQ'}),entry(4,6,14,'sell',110,1,{fee:1}),
    entry(5,6,15,'income',2),entry(6,7,10,'dividend',1,0,{symbol:'QQQ'})];
  const market={...feed(bars([102,110,90])),assets:{QQQ:feed(bars([11,12,8]))}};
  const {points,sales}=portfolioStats(entries,market);
  assert.deepEqual(reportKeys(points,'month'),['2026-01']);
  assert.deepEqual(reportKeys(points,'day'),[day(7),day(6),day(5)]);
  for(const key of ['','2026','2026-01']){
    const r=investmentReport(entries,sales,points,key);
    near(r.total,8);
    assert.equal(r.rows.length,2);
    const [t,q]=r.rows;
    assert.equal(t.closed,true);
    assert.equal(t.symbol,'TQQQ');
    assert.equal(t.stats.winRate,100);
    near(t.stats.avgDays,28/24);
    near(t.fees,1);
    near(t.pnl,9);
    near(q.pnl,-3);
    near(q.dividends,1);
    near(t.contribution+q.contribution+r.neutralWeight,100);
    near(r.neutral,2);
    near(r.total,t.pnl+q.pnl+r.neutral);
  }
  const daily=investmentReport(entries,sales,points,day(6));
  near(daily.rows.find(r=>r.symbol==='TQQQ').pnl,7);
  near(daily.rows.find(r=>r.symbol==='QQQ').pnl,2);
  near(daily.total,11);
  assert.equal(investmentReport(entries,sales,points,'2020'),null);
});

test('ranking normalizes to the same valid close, neutralizes funding, respects splits and drops gaps',()=>{
  const entries=[...base,entry(3,6,12,'cash',500)];
  const prices=[100,110,99,100];
  const market={...feed(bars(prices)),assets:{QQQ:{...feed(bars([100,50,55,60])),splits:[{at:at(6,9),ratio:2}]}}};
  const {points}=portfolioStats(entries,market);
  const mock=prices.map((_,i)=>({day:day(i+5),closed:true,incomplete:false,equity:{rules:1000+50*i,ai:500+50*i}}));
  const out=benchmarkComparison(points,market,mock,['TQQQ','QQQ','rules','ai']);
  assert.equal(out.days.length,4);
  for(const row of out.rows)near(row.values[0],0);
  near(out.rows[0].values[1],10/600*100);
  near(out.rows[1].drawdown,-10);
  near(out.rows[2].gain,20);
  near(out.rows[2].values[1],0);
  near(out.rows[3].gain,15);
  near(out.rows[4].gain,30);
  near(out.rows[3].excess,out.rows[0].gain-15);
  assert.ok(out.rows[0].volatility>0);
  mock[1].incomplete=true;
  const cut=benchmarkComparison(points,market,mock,['rules']);
  assert.deepEqual(cut.days,[day(7),day(8)]);
  assert.equal(cut.rows[0].volatility,null);
  assert.equal(benchmarkComparison(points,market,mock,['SPY']),null);
  assert.deepEqual(benchmarkComparison(points,market,[],['TQQQ'],1).days,[day(7),day(8)]);
});

test('benchmark comparisons skip intraday marks, accept real early closes and do not span a missing weekday',()=>{
  const rows=[{...base[0],at:marketTime('2026-12-22',9)},{...base[1],at:marketTime('2026-12-22',10)}];
  const marks=['2026-12-22','2026-12-23','2026-12-24','2026-12-28'].map(d=>({at:marketTime(d,earlyClose(d)?13:16),price:101}));
  const q={...feed(marks),at:marketTime('2026-12-29',12),price:105};
  const {points}=portfolioStats(rows,q);
  assert.equal(benchmarkComparison(points,q,[],['TQQQ']).days.length,4);
  assert.deepEqual(benchmarkComparison(points.filter(p=>p.day!=='2026-12-23'),q,[],['TQQQ']).days,['2026-12-24','2026-12-28']);
});

test('combined trade filters use the US date and net sale result, without changing source order',()=>{
  const entries=[...base,entry(3,6,15,'sell',110,1),entry(4,7,9,'buy',100,1,{symbol:'QQQ'}),entry(5,7,12,'sell',100,1,{symbol:'QQQ',fee:1})];
  const sales=new Map(portfolioStats(entries,null).sales.map(s=>[s.entry.id,s]));
  const filtered=(extra={},text='',group='all')=>filterTransactions(entries,sales,group,text,{...defaultFilters,...extra}).map(e=>e.id);
  assert.deepEqual(filtered({from:day(6),to:day(6),symbol:'TQQQ',outcome:'profit',direction:'sell'}),['3']);
  assert.deepEqual(filtered({outcome:'loss'}),['5']);
  assert.deepEqual(filtered({symbol:'QQQ',direction:'buy'},'qqq'),['4']);
  assert.deepEqual(filtered({direction:'sell'},day(6)),['3']);
  assert.deepEqual(filtered({},'','cash'),['1']);
  assert.deepEqual(entries.map(e=>e.id),['1','2','3','4','5']);
});
