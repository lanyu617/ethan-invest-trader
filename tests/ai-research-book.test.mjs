import assert from 'node:assert/strict';
import test from 'node:test';
import { researchBook, isTradingDay, settlementDay } from '../src/ai/research-book.ts';

const now = Date.parse('2026-12-07T16:00:00Z');
const close = (x,y) => assert(Math.abs(x-y)<1e-7,x+' vs '+y);
const trade = (id,kind,day,price,shares,note='',options={}) => ({
  id,kind,at:day+'T15:00:00Z',price,shares,note,fee:0,...options
});
const cash = trade('deposit','cash','2026-11-30',10000,0);
const bar = (day,high) => ({
  at:day+'T21:00:00Z',open:high-1,low:high-2,high,close:high-1,volume:100
});
const quote = (bars=[bar('2026-12-01',500),bar('2026-12-02',57.5),
  bar('2026-12-03',59.253),bar('2026-12-04',57)],splits=[]) => ({
  at:new Date(now).toISOString(),price:56,source:'test',bars,splits,
  marks:bars.map(b=>({at:b.at,price:b.close}))
});
const total = a => a.reduce((x,y)=>x+y,0);

test('combine same-day tagged fills and keep fee-adjusted remaining cost after a partial sale',()=>{
  const entries=[cash,trade('c','buy','2026-12-01',100,10,'[底仓]'),
    trade('b','buy','2026-12-01',48,3,'[1档]',{fee:.03}),
    trade('a','buy','2026-12-01',52,3,'补单【1档】',{fee:.09}),
    trade('d','buy','2026-12-01',80,2,'[2档]'),
    trade('s','sell','2026-12-04',60,2,'[1档]',{fee:.1})];
  const state=researchBook(entries.reverse(),quote(),now);
  assert.deepEqual(state.issues,[]);
  assert.equal(state.estimated,false);
  assert.equal(state.held,16);assert.equal(state.core,10);
  assert.equal(state.lots.length,2);
  const [x,y]=state.lots;
  assert.equal(x.sleeve,1);assert.equal(x.shares,4);
  close(x.price,50);close(x.unitCost,50.02);close(x.cost,200.08);
  assert.equal(x.activation,58);assert.equal(x.peak,59.253);assert.equal(x.stop,57.47);
  assert.equal(y.sleeve,2);assert.equal(y.stop,null);
  close(state.cash,8659.78);
  close(total(state.sleeveCash),state.cash);
  close(state.sleeveCash[0],1800-300.12+119.9);close(state.sleeveCash[1],1640);
  assert.equal(state.pending,0);
  assert.deepEqual(JSON.parse(JSON.stringify(state)),state);
});

test('adjust prior daily highs and ledger splits once, ignore other tickers and intraday highs',()=>{
  const split={at:'2026-12-03T05:00:00Z',ratio:2};
  const q=quote([bar('2026-12-01',1000),bar('2026-12-02',121),bar('2026-12-03',59),
    bar('2026-12-04',55),{...bar('2026-12-07',250),at:'2026-12-07T15:00:00Z'}],
    [split,{...split,symbol:'QLD',ratio:3},{at:'2026-12-08T05:00:00Z',ratio:2}]);
  const rows=[trade('p','buy','2026-12-01',100,10,'[3档]',{fee:1}),
    trade('c','buy','2026-12-01',100,5,'[底仓]'),
    trade('s','split','2026-12-03',2,1,'',{at:split.at})];
  const a=researchBook(rows,q,now);
  assert.deepEqual(a.issues,[]);
  assert.deepEqual(a,researchBook(rows.slice(0,2),q,now));
  assert.equal(a.core,10);assert.equal(a.held,30);
  const [lot]=a.lots;
  assert.equal(lot.price,50);assert.equal(lot.peak,60.5);
  assert.equal(lot.stop,58.68);assert.equal(lot.activation,58);close(lot.cost,1001);
  const bad=researchBook([...rows.slice(0,2),{...rows[2],price:3}],q,now);
  assert.match(bad.issues.join(''),/冲突/);
  const cents=researchBook([{...rows[0],price:100.02}],q,now);
  assert.equal(cents.lots[0].activation,116.03/2);
  assert.match(researchBook(rows,{...q,splits:[split,split]},now).issues.join(''),/重复/);
});

test('reserve oldest unlabelled shares, estimate five sleeves and sell rolling inventory first',()=>{
  const state=researchBook([cash,trade('old','buy','2026-12-01',10,10),
    trade('other','buy','2026-12-02',50,100),
    trade('s','sell','2026-12-03',55,10)],quote(),now);
  assert.equal(state.core,10);assert.equal(state.held,100);
  assert.equal(state.estimated,true);assert.deepEqual(state.issues,[]);
  assert.match(state.notes.join(''),/估/);
  assert.deepEqual(state.lots.map(l=>[l.sleeve,l.shares,l.price]),[1,2,3,4,5].map(n=>[n,18,50]));
  assert(state.sleeveCash.every(x=>x>=0));
  close(total(state.sleeveCash),state.cash);
  const tagged=researchBook([trade('a','buy','2026-12-02',40,20,'[底仓]'),
    trade('b','buy','2026-12-03',100,30,'[4档]'),trade('c','sell','2026-12-04',90,17)],quote(),now);
  assert.equal(tagged.core,20);
  assert.equal(tagged.lots[0].shares,13);
  assert.equal(tagged.cash,null);assert.equal(total(tagged.sleeveCash),0);
});

test('future ledger records, impossible lot matches and missing intervening bars block a plan',()=>{
  const buy=trade('b','buy','2026-12-01',45,10,'[1档]');
  const bad=[
    [trade('p','sell','2026-12-07',40,1,'[1档]',{at:'2026-12-07T21:00:00Z'}),/未生效/],
    [trade('s','sell','2026-12-03',52,3,'[2档]'),/超过/],
    [trade('z','buy','2026-12-03',52,3,'[底仓][1档]'),/冲突/],
    [trade('z','buy','2026-12-03',52,3,'[6档]'),/越界/]
  ];
  for(const [e,expected] of bad)assert.match(researchBook([buy,e],quote(),now).issues.join(''),expected);
  const q=quote();q.bars.splice(2,1);
  const partial=researchBook([buy],q,now);
  assert.match(partial.issues.join(''),/日线缺失/);
  assert.equal(partial.lots[0].peak,null);
  assert.equal(partial.lots[0].stop,null);
  const current=researchBook([trade('x','buy','2026-12-07',40,2,'[3档]')],quote(),now);
  assert(current.boughtToday);assert(!current.lots[0].eligible);
  assert.equal(current.lots[0].peak,null);
});

test('T+1 with New York dates holds back net proceeds across symbols and bank holidays',()=>{
  const t=[trade('a','buy','2026-10-08',60,10,'[3档]'),
    trade('o','buy','2026-10-08',100,2,'',{symbol:'QQQ'}),
    trade('s','sell','2026-10-09',61,10,'[3档]',{fee:.15}),
    trade('f','sell','2026-10-09',110,2,'',{fee:.01,amount:219.99,symbol:'QQQ',tradeDate:'2026-10-09',datePrecision:'day'})];
  const read=date=>researchBook(t,quote([bar('2026-10-08',60)]),Date.parse(date));
  close(read('2026-10-12T20:00:00Z').pending,829.84);
  close(read('2026-10-13T03:59:59Z').pending,829.84);
  close(read('2026-10-13T04:00:00Z').pending,0);
  assert(isTradingDay('2026-10-12'));assert(isTradingDay('2026-11-11'));
  assert(!isTradingDay('2026-11-26'));assert(!isTradingDay('2026-04-03'));
  assert(!isTradingDay('2025-01-09'));assert(!isTradingDay('2026-02-31'));
  for(const [sold,due] of [
    ['2025-01-08','2025-01-09'],['2026-04-02','2026-04-06'],['2026-07-02','2026-07-06'],
    ['2026-11-10','2026-11-12'],['2026-11-25','2026-11-27'],['2026-12-31','2027-01-04'],
    ['2027-06-17','2027-06-21'],['2027-12-30','2027-12-31']
  ])assert.equal(settlementDay(sold),due);
});
