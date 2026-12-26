import test from 'node:test';
import assert from 'node:assert/strict';
import {advanceStream,mergedPrices} from '../src/hooks/use-broker-stream.ts';
import {historyDue} from '../src/lib/market-pages.ts';

test('one stream preserves the latest delay flag, rejects late delivery and keeps fallback independent',()=>{
  const first={price:100,realtime:true,at:'2026-12-07T15:00:00Z'};
  const second={price:95,realtime:false,at:'2026-12-07T15:01:00Z'};
  const next=advanceStream({TQQQ:first},{TQQQ:second});
  assert.equal(next.TQQQ,second);
  assert.equal(advanceStream(next,{TQQQ:first}).TQQQ,second);
  assert.equal(mergedPrices({},next).TQQQ,second);
  assert.equal(mergedPrices({TQQQ:{...second,realtime:true}},next).TQQQ.realtime,true);
});

test('a persistent tab refreshes historical candles after close and on a later return, respecting early closes',()=>{
  const old={marks:[{at:'2026-12-04T21:00:00Z'}]};
  const before=Date.parse('2026-12-07T20:10:00Z'),bell=Date.parse('2026-12-07T21:00:00Z');
  assert.equal(historyDue(old,before,bell-1),false);
  assert.equal(historyDue(old,before,bell+60000),true);
  assert.equal(historyDue(old,bell+60000,bell+61000),false);
  assert.equal(historyDue(old,before,Date.parse('2026-12-08T17:00:00Z')),true);
  const early=Date.parse('2026-12-24T18:00:00Z');
  assert.equal(historyDue(old,early-60000,early+60000),true);
  assert.equal(historyDue({marks:[{at:'2026-12-24T18:00:00Z'}]},early+700000,Date.parse('2026-12-26T17:00:00Z')),false);
});
