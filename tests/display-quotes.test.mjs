import assert from 'node:assert/strict';
import test from 'node:test';
import {displayQuote,rememberQuotes} from '../src/lib/display-quotes.ts';

const now=Date.parse('2026-12-29T19:30:00Z');
const quote=(price,at='2026-12-29T19:29:00Z')=>({price,at,realtime:true,bid:price-1,ask:price+1,volume:50,close:98});
const first={TQQQ:quote(100),SPY:quote(500),AAA:{...quote(18),realtime:false}};
const symbols=Object.keys(first);

test('partial polls and dropped streams retain a dated price, never a live trading quote',()=>{
  const initial=rememberQuotes(undefined,'a',symbols,first,now);
  const partial={SPY:quote(501,'2026-12-29T19:29:01Z')};
  const next=rememberQuotes(initial,'a',symbols,partial,now);
  assert.equal(next.rows.SPY.price,501);
  assert.deepEqual(next.rows.AAA,{price:18,at:first.AAA.at,source:'嘉信延迟报价'});
  assert.equal(displayQuote('SPY',partial.SPY,next.rows.SPY,null,now),partial.SPY);
  const fallback=displayQuote('TQQQ',partial.TQQQ,next.rows.TQQQ,null,now);
  assert.deepEqual(fallback,{price:100,at:first.TQQQ.at,source:'嘉信上次报价'});
  assert.equal(Object.hasOwn(fallback,'realtime'),false);
  assert.equal(partial.TQQQ,undefined);
  const late=quote(888,'2026-12-29T18:10:00Z');
  assert.equal(displayQuote('TQQQ',late,fallback,null,now),fallback);
  assert.equal(rememberQuotes(next,'a',symbols,{TQQQ:late},now).rows.TQQQ.price,100);
});

test('removed symbols and an account or authorization change discard old observations',()=>{
  const before=rememberQuotes(undefined,'a',symbols,first,now);
  const after=rememberQuotes(before,'a',['SPY'],first,now);
  assert.deepEqual(Object.keys(after.rows),['SPY']);
  assert.deepEqual(rememberQuotes(before,'b',symbols,{},now).rows,{});
  assert.equal(rememberQuotes(before,undefined,symbols,first,now),undefined);
});

test('a verified account close can be shown when the live quote is missing, stale or invalid',()=>{
  const close={price:50,at:'2026-12-28T21:00:00Z'};
  const history={...close,source:'嘉信历史收盘',dailySource:'Schwab',marks:[close]};
  const expected={...close,source:'嘉信收盘价'};
  assert.deepEqual(displayQuote('TQQQ',undefined,undefined,history,now),expected);
  const older=quote(49,'2026-12-28T20:59:59Z');
  assert.deepEqual(displayQuote('TQQQ',older,undefined,history,now),expected);
  assert.equal(displayQuote('TQQQ',first.TQQQ,undefined,history,now),first.TQQQ);
  const day={...history,source:'嘉信实时',price:51,at:'2026-12-29T18:10:00Z'};
  assert.deepEqual(displayQuote('AAA',undefined,undefined,{assets:{AAA:day}},now),
    {at:day.at,price:51,source:'嘉信上次报价'});
  assert.equal(displayQuote('QQQ',undefined,undefined,history,now),undefined);
  assert.equal(displayQuote('TQQQ',undefined,undefined,{...history,source:'Manual quote'},now),undefined);
  for(const invalid of [quote(-1),quote(0),quote(Infinity),quote(10,'bad'),quote(11,'2026-12-30T20:00:00Z')]){
    assert.deepEqual(displayQuote('TQQQ',invalid,undefined,history,now),expected);
    assert.equal(displayQuote('TQQQ',invalid,undefined,null,now),undefined);
  }
});
