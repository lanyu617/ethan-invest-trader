import test from 'node:test';
import assert from 'node:assert/strict';
import { value, saleResults } from '../src/portfolio.ts';
import { ledgerPositions } from '../src/lib/ledger-positions.ts';

function event(symbol, day, kind, shares, price, fee=0) {
  return {id:symbol+day+kind, symbol, at:'2026-01-0'+day+'T20:30:00Z', kind, shares, price, fee, note:''};
}
const positions = entries => ledgerPositions(value(entries,null).positions, saleResults(entries,null).reverse());

test('ledger separates closed symbols from partial sales, reopened positions and dividend-only records',()=>{
  const rows=[
    event('QQQ',5,'buy',1,100), event('SPY',5,'buy',3,100),event('A',5,'dividend',0,2),
    event('SPY',6,'sell',2,125),event('QQQ',6,'sell',1,110),
    event('QQQ',7,'buy',1,109),event('TQQQ',7,'buy',2,25,1),
    event('TQQQ',8,'split',1,2),event('TQQQ',9,'sell',4,15,1)
  ];
  const {held,closed}=positions(rows);
  assert.deepEqual(held.map(p=>p.symbol),['QQQ','SPY']);
  assert.deepEqual(closed.map(p=>p.symbol),['TQQQ']);
  assert.equal(closed[0].realized,8);
  assert.equal(closed[0].marketValue,0);
});

test('closed symbols use the last US sale date and total all cycles including fees and dividends',()=>{
  const rows=[
    event('QQQ',5,'buy',2,100),event('SPY',5,'buy',1,300),
    event('QQQ',6,'sell',2,105),event('SPY',7,'sell',1,295),
    event('QQQ',7,'buy',1,110),event('QQQ',8,'sell',1,117,1),event('QQQ',9,'dividend',0,3,1)
  ];
  const {closed}=positions(rows);
  assert.deepEqual(closed.map(p=>[p.symbol,p.lastSold,p.total]),[['QQQ','2026-01-08',18],['SPY','2026-01-07',-5]]);
});
