import test from 'node:test';
import assert from 'node:assert/strict';
import {history, profitPeaks} from '../src/portfolio.ts';

const at=(day,hour=10)=>`2026-01-${String(day).padStart(2,'0')}T${hour}:00:00Z`;
const trade=(id,day,kind,price,shares,extra={})=>({id,at:at(day),kind,price,shares,fee:0,note:'',...extra});
const mark=(day,price)=>({at:at(day,15),price});
const quote=(day,price,marks=[])=>({...mark(day,price),marks,source:'test',splits:[]});
const empty={amount:null,rate:null};
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-9,`${a} differs from ${b}`);

test('floating peaks use remaining position cost and exclude realized gains, dividends and deposits',()=>{
  const entries=[
    trade('fund',1,'cash',5000,0),
    trade('open',2,'buy',100,1),
    trade('add',3,'buy',100,9),
    trade('partial',4,'sell',160,6),
    trade('div',5,'dividend',25,0),
  ];
  const market=quote(5,110,[mark(2,150),mark(3,115),mark(4,105)]);
  const points=history(entries,market);
  assert.equal(points.at(-1).total,425);
  const peaks=profitPeaks(entries,market,points);
  assert.deepEqual(peaks.floating,{amount:150,rate:50});
  assert.deepEqual(peaks.realized,{amount:360,rate:60});
  // A newer quote can raise the dollar peak without raising the rate peak.
  assert.deepEqual(profitPeaks(entries,{...market,price:145}).floating,{amount:180,rate:50});
});

test('realized peaks include every sale across symbols in ledger order, even without daily marks',()=>{
  const entries=[
    trade('t1',2,'buy',100,10),
    trade('q1',2,'buy',20,20,{symbol:'QQQ'}),
    trade('c',3,'sell',80,5,{at:at(3,14)}),
    trade('b',3,'sell',22,10,{symbol:'QQQ'}),
    trade('a',3,'sell',150,1),
    trade('withdraw',4,'cash-out',120,0),
    trade('dividend',4,'dividend',100,0),
  ];
  // Sale a locks in 50 on 100, b raises cumulative profit to 70 on 300,
  // c lowers it to -30. All three settle into the same daily valuation.
  const result=profitPeaks(entries,null);
  assert.deepEqual(result.floating,empty);
  assert.deepEqual(result.realized,{amount:70,rate:50});
});

test('partial sale uses actual net amounts and split-adjusted weighted cost, with manual splits taking precedence',()=>{
  const entries=[
    trade('buy1',2,'buy',10.004,3,{fee:.1,amount:30.11}),
    trade('buy2',3,'buy',20.001,3,{fee:.2,amount:60.20}),
    trade('sell',5,'sell',9.999,4,{fee:.1,amount:39.90}),
  ];
  const market={...quote(5,10),splits:[{at:at(4),ratio:2}]};
  const result=profitPeaks(entries,market);
  const cost=90.31/3;
  near(result.realized.amount,39.90-cost);
  near(result.realized.rate,(39.90-cost)/cost*100);
  near(result.floating.amount,80-2*cost);
  near(result.floating.rate,(80-2*cost)/(2*cost)*100);
  const manual=[...entries,trade('split',4,'split',2,1)];
  assert.deepEqual(profitPeaks(manual,{...market,splits:[{at:at(4),ratio:3}]}),result);
});

test('cash-only and closed dates cannot create a zero peak when every return was negative',()=>{
  const entries=[
    trade('fund',1,'cash',1000,0),
    trade('open',2,'buy',100,2,{fee:2}),
    trade('close',3,'sell',90,2,{fee:1}),
  ];
  const market=quote(4,200,[mark(1,100),mark(2,80),mark(3,90)]);
  const result=profitPeaks(entries,market);
  assert.deepEqual(result.floating,{amount:-42,rate:-42/202*100});
  assert.deepEqual(result.realized,{amount:-23,rate:-23/202*100});
  assert.deepEqual(profitPeaks(entries,quote(4,200)).floating,empty);
});

test('unpriced or stale positions and absence of sales remain distinct from genuine break-even',()=>{
  const entries=[trade('a',2,'buy',20,5),trade('b',2,'buy',50,2,{symbol:'QQQ'})];
  const market=quote(3,25);
  assert.deepEqual(profitPeaks([],market),{floating:empty,realized:empty});
  assert.deepEqual(profitPeaks(entries,market),{floating:empty,realized:empty});
  assert.deepEqual(profitPeaks(entries,{...market,assets:{QQQ:quote(1,80)}}).floating,empty);
  const flat=[trade('buy',2,'buy',40,5),trade('sell',3,'sell',40,2)];
  const zero={amount:0,rate:0};
  assert.deepEqual(profitPeaks(flat,quote(4,40)),{floating:zero,realized:zero});
});
