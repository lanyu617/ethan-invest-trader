import assert from 'node:assert/strict';
import test from 'node:test';
import { saleResults, value } from '../src/portfolio.ts';
import { transactionTotals, tradeRounds, securityHistory } from '../src/lib/transaction-insights.ts';
import { filterTransactions, defaultFilters } from '../src/lib/portfolio-report.ts';

const at=(day,hour=16)=>'2026-01-'+String(day).padStart(2,'0')+'T'+hour+':00:00Z';
const event=(id,day,kind,shares,price,fee=0,symbol='TQQQ',hour=16)=>({
  id,kind,at:at(day,hour),symbol,shares,price,fee,note:'',
});
const empty={at:'',price:0,source:'',marks:[],splits:[]};
function report(entries,market=empty,today='2026-01-12'){
  const sales=new Map(saleResults(entries,market).map(s=>[s.entry.id,s]));
  const balance=value(entries,market);
  return {sales,balance,rounds:tradeRounds(entries,market,balance,sales,today)};
}

test('ledger subtotal reuses original sale basis after filtering, including fees once',()=>{
  const entries=[
    event('a',5,'cash',0,1000),
    {...event('b',5,'buy',5,10,1),amount:51},
    {...event('c',6,'sell',2,14,1),amount:27},
    event('d',7,'dividend',0,5,1),
    event('e',8,'cash-out',0,300),
    event('f',9,'income',0,-2),
  ];
  const {sales,balance}=report(entries);
  const rows=filterTransactions(entries,sales,'all','',{...defaultFilters,from:'2026-01-06',direction:'sell'});
  assert.equal(rows.length,1);
  const sub=transactionTotals(rows,sales);
  assert.equal(sub.bought,0);
  assert.equal(sub.sold,27);
  assert.equal(sub.fees,1);
  assert.ok(Math.abs(sub.realized-6.6)<1e-8);
  assert.equal(sub.cashChange,27);
  const all=transactionTotals(entries,sales);
  assert.equal(all.fees,3);
  assert.equal(all.income,2);
  assert.equal(all.netFunding,700);
  assert.equal(all.cashChange,678);
  assert.equal(all.cashChange,balance.cash);
  assert.equal(all.net,balance.realized+balance.dividends);
});

test('partial exits, re-entry and same-day turnover retain independent round results',()=>{
  const entries=[
    event('a',5,'buy',5,10,1),
    event('b',6,'buy',5,12,1),
    event('c',6,'sell',4,12,1),
    event('d',7,'dividend',0,6,1),
    event('e',8,'sell',6,13,1),
    event('f',8,'buy',1,17,0,'TQQQ',17),
    event('g',8,'sell',1,16,0,'TQQQ',18),
    event('h',9,'buy',2,15,1),
  ];
  const {balance,rounds}=report(entries,{...empty,price:18,at:at(12)});
  assert.equal(rounds.length,3);
  const [live,second,first]=rounds;
  assert.equal(first.index,1);
  assert.equal(first.rows.length,5);
  assert.equal(first.days,3);
  assert.equal(first.totals.bought,112);
  assert.equal(first.totals.sold,124);
  assert.equal(first.totals.fees,5);
  assert.ok(Math.abs(first.pnl-17)<1e-8);
  assert.ok(Math.abs(first.rate-1700/112)<1e-8);
  assert.equal(second.days,0);
  assert.equal(second.pnl,-1);
  assert.equal(live.end,null);
  assert.equal(live.days,3);
  assert.equal(live.pnl,5);
  assert.equal(live.index,3);
  assert.ok(Math.abs(rounds.reduce((n,r)=>n+r.pnl,0)-balance.total)<1e-8);
});

test('multi-symbol split events respect explicit ledger overrides and missing open marks',()=>{
  const entries=[
    event('a',5,'buy',2,30,0,'QQQ'),
    event('b',5,'buy',2,10),
    event('c',6,'split',1,3),
    event('d',7,'sell',4,20,0,'QQQ'),
    event('e',7,'sell',6,4),
    event('f',9,'buy',1,52,0,'QQQ'),
  ];
  const split={at:at(6),ratio:2};
  const market={...empty,splits:[split],assets:{QQQ:{...empty,splits:[split]}}};
  const {rounds}=report(entries,market);
  assert.equal(rounds.length,3);
  const tqqq=rounds.find(r=>r.symbol==='TQQQ');
  assert.equal(tqqq.rows.length,3);
  assert.equal(tqqq.pnl,4);
  const [open,closed]=rounds.filter(r=>r.symbol==='QQQ');
  assert.equal(closed.pnl,20);
  assert.equal(closed.index,1);
  assert.equal(open.index,2);
  assert.equal(open.pnl,null);
  assert.equal(open.rate,null);
});

test('dividends posted when flat stay in security totals and do not create rounds',()=>{
  const entries=[event('a',5,'buy',1,10),event('b',6,'sell',1,11),event('c',7,'dividend',0,8),
    event('d',8,'dividend',0,3,0,'SPY'),event('e',9,'income',0,4)];
  const {rounds}=report(entries);
  assert.equal(rounds.length,1);
  assert.equal(rounds[0].pnl,1);
  const detail=securityHistory('TQQQ',entries,empty);
  assert.equal(detail.trades.length,3);
  assert.equal(detail.series.at(-1).total,9);
});

test('security chart preserves missing session prices and unknown day gains after a gap',()=>{
  const entries=[event('a',5,'buy',3,10),event('b',6,'sell',1,11)];
  const market={...empty,source:'Schwab',price:19,at:at(7,22),
    marks:[{at:at(5,21),price:11},{at:at(7,21),price:15}]};
  const {series,daily}=securityHistory('TQQQ',entries,market);
  assert.deepEqual(series.map(p=>p.price),[11,null,15]);
  assert.deepEqual(series.map(p=>p.shares),[3,2,2]);
  assert.equal(series[1].events[0].kind,'sell');
  assert.equal(series[1].average,10);
  assert.equal(series[1].total,null);
  assert.equal(daily,null);
});

test('security chart uses the symbol quote, prior close and final sale without a stale price',()=>{
  const entries=[event('a',5,'buy',3,50,0,'SPY'),event('b',6,'sell',3,56,1,'SPY')];
  const market={...empty,source:'Schwab',price:100,at:at(6,21),assets:{SPY:{
    ...empty,source:'Schwab',price:51,at:at(5,21),marks:[{at:at(5,21),price:51}],
  }}};
  const {series,daily,day}=securityHistory('SPY',entries,market);
  assert.equal(day,'2026-01-06');
  assert.equal(daily,14);
  assert.deepEqual(series.map(p=>p.price),[51,null]);
  assert.deepEqual(series.map(p=>p.shares),[3,0]);
  assert.equal(series.at(-1).average,null);
  assert.equal(series.at(-1).total,17);
});

test('a late event on another ticker does not substitute an extended quote for the regular close',()=>{
  const market={...empty,source:'Schwab',price:19,at:at(5,22),marks:[{at:at(5,21),price:11}]};
  const entries=[event('a',5,'buy',3,10),event('b',5,'buy',1,50,0,'SPY',23)];
  const {series,daily}=securityHistory('TQQQ',entries,market);
  assert.equal(series.at(-1).price,11);
  assert.equal(daily,3);
  const subsequent=[...entries,event('c',5,'sell',1,18,0,'TQQQ',23)];
  assert.equal(securityHistory('TQQQ',subsequent,market).series.at(-1).price,null);
});
