import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateRecovery } from '../src/ai/recovery.ts';

const input={held:10,average:110,price:100,cash:1000,reboundPct:8};
const calc=(patch={})=>calculateRecovery({...input,...patch});
const near=(a,b)=>assert(Math.abs(a-b)<1e-8);

test('the minimum whole-share count covers both fees, while the buffer only limits available cash',()=>{
  const r=calc();
  assert.equal(r.needed,3);
  assert.equal(r.trial,3);
  assert.equal(r.capacity,9);
  near(r.reserved,300.60);
  near(r.newAverage,1400.3/13);
  assert(r.targetPnl>=0);
  assert((input.held+2)*108*.999<1100+200*1.001);
  assert(r.breakEven*.999>=r.newAverage);
  assert((r.breakEven-.01)*.999<r.newAverage);
  near(r.targetPnl,13*108*.999-1400.3);
  near(r.downPnl,13*90*.999-1400.3);
  assert(r.downPnl<r.downBefore);
});

test('account cash limits the trial even when a much larger purchase would meet the target',()=>{
  const r=calc({held:752,average:74.6746,price:30.89,cash:155873.92});
  assert.equal(r.needed,12918);
  assert.equal(r.capacity,5036);
  assert.equal(r.trial,5036);
  assert(r.targetPnl<0&&r.afterPct>8&&r.afterPct<r.beforePct);
  assert.equal(calc({cash:300.6}).trial,3);
  assert.equal(calc({cash:300.59}).trial,2);
  assert.equal(calc({cash:0}).trial,0);
});

test('already covered and impossible targets do not create additional shares',()=>{
  const covered=calc({average:95,held:1.25});
  assert.equal(covered.needed,0);
  assert.equal(covered.trial,0);
  assert.equal(covered.beforePct,0);
  assert.equal(covered.afterPct,0);
  const noSpread=calc({reboundPct:.2});
  assert.equal(noSpread.needed,null);
  assert.equal(noSpread.trial,0);
  near(noSpread.newAverage,input.average);
});

test('missing or out-of-range data cannot turn into a valid scenario',()=>{
  for(const patch of [{held:0},{average:-5},{cash:-1},{reboundPct:NaN},{price:Infinity},
    {held:undefined},{price:0},{price:.009},{reboundPct:-.1},{reboundPct:1001}]){
    assert.equal(calc(patch),null);
  }
});
