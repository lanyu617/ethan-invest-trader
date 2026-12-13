import test from 'node:test';
import assert from 'node:assert/strict';
import { matchOrders, sameRisk, updateChecklist } from '../src/ai/day-plan.ts';

const order={id:'buy-4650',side:'buy',shares:3,price:46.50,review:false,allocations:[{shares:3,sleeve:1}]};
const plan={day:'2026-12-09',orders:[order],asOf:'2026-12-09T14:31:00Z'};
const checked={plan,marked:{[order.id]:{order,mark:'placed'}}};

test('same session keeps existing order records, not duplicate tickets, and resets on the next US session',()=>{
  const same=updateChecklist(checked,{...plan,asOf:'2026-12-09T16:30:00Z'});
  assert.equal(matchOrders(same).pending.length,0);
  assert.equal(matchOrders(same).changed,false);
  assert.deepEqual(same.marked,checked.marked);
  const next=updateChecklist(same,{...plan,day:'2026-12-10',asOf:'2026-12-10T14:32:00Z'});
  assert.deepEqual(next.marked,{});
  assert.deepEqual(matchOrders(next).pending,[order]);
  assert.deepEqual(updateChecklist(next,plan),next);
});

test('AI veto keeps recorded broker orders separate and a preview cannot restore a vetoed buy',()=>{
  const decision={...plan,verdict:'avoid',asOf:'2026-12-09T14:34:00Z',orders:[]};
  const reviewed=updateChecklist(checked,decision);
  assert.deepEqual(reviewed.marked,checked.marked);
  assert.equal(matchOrders(reviewed).changed,true);
  const free={...plan,asOf:'2026-12-09T14:42:00Z'};
  assert.deepEqual(updateChecklist(reviewed,free),reviewed);
  const updated=updateChecklist(reviewed,{...free,verdict:'consider'});
  assert.equal(matchOrders(updated).changed,false);
  assert.deepEqual(updateChecklist(updated,decision),updated);
});

test('detects an altered allocation or amount behind the same price',()=>{
  for (const change of [{shares:5},{allocations:[{shares:3,sleeve:3}]}]) {
    const after=updateChecklist(checked,{...plan,orders:[{...order,...change}]});
    const {pending,changed,tracked}=matchOrders(after);
    assert.equal(changed,true);
    assert.deepEqual(pending,[]);
    assert.deepEqual(tracked[0].order,order);
  }
  const risk={maxPositionPct:80,maxLossPct:20,reserveCash:100};
  assert(sameRisk(risk,{...risk,research:true}));
  for(const field of Object.keys(risk))assert(!sameRisk(risk,{...risk,[field]:0}));
});
