import {test} from 'node:test';
import assert from 'node:assert/strict';
import {book,value,validateEntries,history,periods} from '../src/portfolio.ts';
import {freshState,decodeState} from '../src/core.ts';
const entry=(id,kind,price,shares=0,fee=0)=>({id,kind,price,shares,fee,at:`2026-01-${id.padStart(2,'0')}T15:00:00Z`,note:''});
const ledger=()=>validateEntries([entry('1','cash',1000),entry('2','buy',10,20,2),entry('3','sell',15,5,1),entry('4','dividend',10,0,2),entry('5','cash-out',100)]);

test('cash funds purchases and receives net sale proceeds and dividends, without changing profit',()=>{
 const entries=ledger();const b=book(entries);
 assert.equal(b.cash,780);assert.equal(b.shares,15);assert.equal(b.cost,151.5);
 assert.equal(b.deposits-b.withdrawals,900);
 const result=value(entries,null,{price:15,at:'2026-01-05T20:00:00Z'});
 assert.equal(result.totalAssets,1005);assert.equal(result.total,105);
 assert.equal(result.totalAssets-(b.deposits-b.withdrawals),result.total);
 assert.equal(result.total,value(entries.filter(e=>!['cash','cash-out'].includes(e.kind)),null,{price:15,at:'2026-01-05T20:00:00Z'}).total);
});
test('cash edits, deletes and backdated imports replay balances; missing funding stays explicit',()=>{
 const entries=ledger();
 assert.equal(book(entries.filter(e=>e.id!=='5')).cash,880);
 assert.equal(book(entries.map(e=>e.id==='1'?{...e,price:2000}:e)).cash,1780);
 assert.equal(book(validateEntries([...entries].reverse())).cash,780);
 assert.equal(book([entry('2','buy',10,20,2)]).cash,null);
 assert.equal(book([entry('1','cash',100),entry('2','buy',10,20,2)]).cash,-102);
 assert.equal(book(entries,null,Date.parse(entries[1].at)).cash,798);
 assert.equal(book([entry('1','cash',100),entry('2','split',2,1)]).cash,100);
 const state={...freshState(),ledger:entries};assert.deepEqual(decodeState(JSON.stringify(state)),state);
});
test('cash transfers do not invalidate quotes or create daily profit spikes',()=>{
 const entries=validateEntries([entry('1','cash',1000),entry('2','buy',10,10),entry('4','cash',9000)]);
 const market={price:12,at:'2026-01-03T20:00:00Z',marks:[{price:10,at:'2026-01-02T20:00:00Z'}],splits:[],source:'test'};
 assert.equal(value(entries,market,{price:12,at:market.at}).total,20);
 const before=history(entries,market);const after=history(entries,{...market,at:'2026-01-04T20:00:00Z',marks:[...market.marks,{price:12,at:market.at}]});
 assert.equal(after.at(-1).total,before.at(-1).total);
 assert.equal(periods(after,'day',entries).at(-1).pnl,0);
 assert.equal(value([entry('1','cash',1000)],null,null).totalAssets,1000);
});
test('cash records reject invalid amounts, shares and fees',()=>{
 for(const invalid of [entry('1','cash',0),entry('1','cash',-1),entry('1','cash',100,1),entry('1','cash-out',100,0,1)])assert.throws(()=>validateEntries([invalid]));
});
