import assert from 'node:assert/strict';
import test from 'node:test';
import { dayOrders } from '../src/ai/day-orders.ts';
import { finishResearch } from '../src/server/ai-research.ts';

function plan() {
  const lot = { day: '2026-12-04', sleeve: 1, shares: 2.6, price: 85, cost: 221, peak: 102,
    activation: 98.6, stop: 98.94, eligible: true, triggered: false };
  return {
    version: 4, status: 'normal', asOf: '2026-12-08', quote: 100, reasons: [],
    core: 10, held: 15.2, available: 550, reserved: 541.06, buyShares: 6, sellShares: 0,
    orders: [
      { sleeve: 1, orders: [{ price: 90, shares: 1 }] },
      { sleeve: 2, orders: [{ price: 90, shares: 3 }, { price: 89.99, shares: 2 }] },
      { sleeve: 3, orders: [{ price: 89.98, shares: 0 }] },
    ],
    lots: [lot, { ...lot, day: '2026-12-07', sleeve: 3 }],
  };
}

test('equal-price limits merge without repricing, preserving shares and allocation for each sleeve', () => {
  const p = plan(), before = structuredClone(p);
  const [high, low, stop] = dayOrders(p);
  assert.deepEqual([high,low].map(o => [o.side,o.price,o.shares,o.review]), [
    ['buy',90,4,false], ['buy',89.99,2,false],
  ]);
  assert.deepEqual(high.allocations, [{sleeve:1,shares:1},{sleeve:2,shares:3}]);
  assert.deepEqual(p, before);
  p.orders.reverse();
  p.lots.reverse();
  assert.deepEqual(dayOrders(p), [high,low,stop]);
  p.quote = 90;
  const changed = dayOrders(p);
  assert.deepEqual(changed.map(o => o.id), [high.id, low.id, stop.id]);
  assert.deepEqual(changed.map(o => o.review), [true,false,true]);
  p.quote = 80;
  assert(dayOrders(p).every(o => o.review));
});

test('standing stops use whole shares per activated rolling lot and are independent of new buys', () => {
  const p = plan();
  p.status = 'paused';
  const [stop] = dayOrders(p);
  assert.deepEqual(dayOrders(p), [{
    id: stop.id, side:'sell', price:98.94, shares:4, review:false,
    allocations:[{sleeve:1,shares:2,day:'2026-12-04'},{sleeve:3,shares:2,day:'2026-12-07'}],
  }]);
  p.lots[0].triggered = true;
  assert.equal(dayOrders(p)[0].review, true);
  p.lots[0].eligible = false;
  p.lots[1].stop = null;
  p.lots.push({...plan().lots[0],sleeve:0});
  assert.deepEqual(dayOrders(p), []);
});

test('AI deferral removes only buys, and same-price opposite sides have distinct IDs', () => {
  const p = plan();
  p.status = 'resumed';
  p.orders = [1,2,3,4,5].map(sleeve => ({sleeve,orders:[{price:98.94,shares:1}]}));
  p.buyShares = 5; p.reserved = 495.69;
  const [buy,sell] = dayOrders(p);
  assert.equal(buy.shares, 5);
  assert.equal(buy.price, sell.price);
  assert.notEqual(buy.id, sell.id);
  finishResearch({verdict:'observe'}, p, {action:'conditional_buy'});
  assert.deepEqual(dayOrders(p), [sell]);
});

test('blocked or malformed data cannot produce over-budget buys or sales of the core', () => {
  for (const change of [{status:'blocked'},{quote:null},{quote:NaN},{quote:0}]) {
    assert.deepEqual(dayOrders({...plan(), ...change}), []);
  }
  for (const change of [{available:541.05},{reserved:541.05},{buyShares:5},{buyShares:0}]) {
    assert.deepEqual(dayOrders({...plan(), ...change}).map(o => o.side), ['sell']);
  }
  const p = plan();
  p.held = 13;
  assert.deepEqual(dayOrders(p).map(o => o.side), ['buy','buy']);
  p.orders[0].orders[0].price = 89.999;
  assert.deepEqual(dayOrders(p), []);
});
