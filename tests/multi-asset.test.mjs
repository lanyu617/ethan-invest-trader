import {test} from 'node:test';
import assert from 'node:assert/strict';
import {book,value,history,validateEntries} from '../src/portfolio.ts';
import {parseSchwab} from '../server/schwab-import.mjs';
import {decodeState,freshState} from '../src/core.ts';
const trade=(id,symbol,kind,shares,price,day='02')=>({id,symbol,kind,shares,price,fee:0,note:'',at:`2026-01-${day}T15:00:00Z`});
const quote=(price,splits=[])=>({price,at:'2026-01-05T21:00:00Z',source:'test',marks:[{at:'2026-01-02T21:00:00Z',price}],splits});
test('each asset has independent cost, splits and quotes; shared cash reconciles',()=>{
 const entries=validateEntries([{id:'cash',kind:'cash',price:1000,shares:0,fee:0,note:'',at:'2026-01-01T15:00:00Z'},trade('a','TQQQ','buy',2,100),trade('b','GOOGL','buy',1,300),trade('c','SPYU','buy',5,20)]);
 const market={...quote(60,[{at:'2026-01-03T05:00:00Z',ratio:2}]),assets:{GOOGL:quote(330),SPYU:quote(25)}};
 const b=value(entries,market,{price:60,at:market.at});
 assert.equal(b.cash,400);assert.equal(b.marketValue,695);assert.equal(b.total,95);assert.equal(b.totalAssets,1095);
 assert.deepEqual(b.positions.map(p=>[p.symbol,p.shares]),[['TQQQ',4],['GOOGL',1],['SPYU',5]]);
 assert.equal(value(entries,{...market,assets:{GOOGL:market.assets.GOOGL}},null).total,null);
 assert.throws(()=>book([...entries,trade('bad','GOOGL','sell',2,330,'04')]));
 const days=history(entries,market);assert.equal(days.at(-1).total,95);
});
test('Schwab imports preserve rounded cash amount, date-only precision, as-of and stable IDs',()=>{
 const input={TotalTransactionsAmount:'$79.99',TotalFeesAndCommAmount:'$0.00',BrokerageTransactions:[{Date:'07/02/2026',Action:'Buy',Symbol:'GOOGL',Quantity:'2',Price:'$10.005','Fees & Comm':'',Amount:'-$20.01'},{Date:'07/02/2026 as of 07/01/2026',Action:'Wire Received',Symbol:'',Quantity:'',Price:'','Fees & Comm':'',Amount:'$100.00'}]};
 const entries=parseSchwab(input);assert.equal(entries[0].tradeDate,'2026-07-01');assert.equal(entries[0].at,'2026-07-01T04:00:00.000Z');assert.equal(entries[1].datePrecision,'day');assert.equal(entries[1].amount,20.01);
 assert.equal(Math.round(book(entries).cash*100),7999);
 assert.deepEqual(parseSchwab(input),entries);
 const state=decodeState(JSON.stringify({...freshState(),ledger:entries}));assert.equal(state.schema,2);assert.deepEqual(state.ledger,entries);
 assert.throws(()=>parseSchwab({...input,TotalTransactionsAmount:'$80'}));
 assert.throws(()=>parseSchwab({...input,BrokerageTransactions:[{...input.BrokerageTransactions[0],Action:'Unknown'}]}));
});
