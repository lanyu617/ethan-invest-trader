import {test} from 'node:test';
import assert from 'node:assert/strict';
import {history,periods} from '../src/portfolio.ts';

test('ongoing periods accumulate through available valuations without waiting for period end',()=>{
 const entries=[{id:'1',kind:'buy',price:10,shares:10,fee:0,note:'',at:'2026-01-02T14:00:00Z'}];
 const marks=[{at:'2026-01-02T15:00:00Z',price:11},{at:'2026-01-05T15:00:00Z',price:12},{at:'2026-01-06T15:00:00Z',price:14},{at:'2026-01-07T15:00:00Z',price:13}];
 // Monday, Tuesday and Wednesday update the same ongoing week.
 for(let count=2;count<=4;count++){
  const latest=marks[count-1];
  const points=history(entries,{...latest,marks:marks.slice(0,count-1),splits:[],source:'test'});
  const week=periods(points,'week',entries).at(-1);
  assert.equal(week.key,'2026-01-05 周');
  assert.equal(week.complete,true);
  assert.equal(week.pnl,[10,30,20][count-2]);
  assert.equal(week.rate,week.pnl/110*100);
  for(const period of ['month','year']){
   const row=periods(points,period,entries).at(-1);
   assert.equal(row.complete,true);
   assert.equal(row.pnl,[20,40,30][count-2]);
  }
 }
 // An intraday update counts immediately, without waiting for the close.
 const points=history(entries,{at:'2026-01-07T15:30:00Z',price:13.5,marks,splits:[],source:'test'});
 assert.equal(periods(points,'day',entries).at(-1).pnl,-5);
 assert.equal(periods(points,'week',entries).at(-1).pnl,25);
});
