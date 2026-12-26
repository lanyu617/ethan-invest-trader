import assert from 'node:assert/strict';
import test from 'node:test';
import { activityBook, reconcile } from '../src/server/schwab-history.ts';
import { brokerClient } from '../src/server/schwab-client.ts';
import { brokerPortfolio, withQuote, applyPrices } from '../src/lib/broker-portfolio.ts';
import { portfolioFingerprint } from '../src/ai/types.ts';
import { cloudSettings } from '../src/server/endpoints.ts';
import { schwabSource } from '../src/server/broker-market.ts';
import { freshState } from '../src/core.ts';
import { book } from '../src/portfolio.ts';

const day = '2025-12-15', time = day+'T16:00:00Z', now = Date.parse(time);
const row = (type, netAmount, activityId, extra={}) => ({type, netAmount, time, activityId, status:'VALID', tradeDate:day, ...extra});
const buy = row('TRADE', -100.12, 2, {transferItems:[{amount:2,price:50,instrument:{
  assetType:'COLLECTIVE_INVESTMENT',type:'EXCHANGE_TRADED_FUND',symbol:'TQQQ'
}}]});
const rows = [row('WIRE_IN', 500, 1), buy, row('JOURNAL', 100, 3, {subAccount:'CASH'}),
  row('JOURNAL', -100, 4, {subAccount:'MARGIN'}), row('DIVIDEND_OR_INTEREST',2,5), row('JOURNAL',-.25,6)];
const history = activityBook(rows,'key',now-1);
const positions = [{symbol:'TQQQ',long:2,short:0}];

test('date-only activity uses the Eastern session close, but timed fills retain the actual instant',()=>{
  const dated=activityBook([{...buy,time:undefined,tradeDate:'2026-12-24'}],'key',now-1).entries[0];
  assert.equal(dated.at,'2026-12-24T18:00:00.000Z');
  assert.equal(dated.tradeDate,'2026-12-24');
  assert.equal(dated.datePrecision,'day');
  const timed=activityBook([buy],'key',now-1).entries[0];
  assert.equal(timed.at,new Date(time).toISOString());
  assert.equal(timed.tradeDate,undefined);
});

test('broker history reconciles ETF net fees and signed income without counting internal sweeps', () => {
  assert.equal(history.entries.length,4);
  const b=book(history.entries);
  assert.equal(b.fees,.12);
  assert.equal(b.dividends,1.75);
  assert.equal(b.deposits,500);
  assert.equal(reconcile(history,401.63,positions),null);
  assert.ok(reconcile(history,401.66,positions));
  assert.ok(reconcile(history,401.63,[]));
  assert.ok(reconcile(activityBook([...rows,row('UNKNOWN',1,7)],'key',now-1),401.63,positions));
  assert.deepEqual(activityBook([...rows.reverse(),buy],'key',now-1,history),history);
  assert.deepEqual(activityBook([],'key',now+1,history),history);
});

test('only reconciled single-account history is used, cash excludes credit, changes invalidate plans',()=>{
  const state={ledger:[{id:'manual'}]};
  const account={cash:401.63,available:800,orders:[],history,positions,mismatch:null};
  const view={status:'connected',snapshot:{accounts:[account],at:now}};
  const first=brokerPortfolio(state,view,now);
  assert.equal(first.state.ledger.length,4);
  assert.equal(first.available,401.63);
  assert.equal(first.block,null);
  assert.equal(state.ledger.length,1);
  assert.ok(brokerPortfolio(state,view,now+13*60000).block);
  account.available=50;
  account.orders.push({status:'WORKING'});
  const next=brokerPortfolio(state,view,now);
  assert.equal(next.available,50);
  assert.match(next.block,/未完成订单/);
  assert.notEqual(portfolioFingerprint(first.state),portfolioFingerprint(next.state));
  account.mismatch='pending';
  assert.deepEqual(brokerPortfolio(state,view,now).state.ledger,[]);
  view.snapshot.accounts.push(account);
  assert.equal(brokerPortfolio(state,view,now).account,undefined);
});

test('quote age, session, realtime permission and outages are distinct',()=>{
  const q={price:50,at:time,realtime:true};
  const live=withQuote(null,q,now);
  assert.equal(live.source,'嘉信实时');
  assert.equal(withQuote(null,q,now+121000).source,'嘉信旧报价');
  assert.equal(withQuote(null,q,now+86400000*5).source,'嘉信休市 / 盘外');
  assert.equal(withQuote(null,{...q,realtime:false},now).source,'嘉信延迟');
  assert.equal(applyPrices(live,{},true).source,'嘉信旧报价');
});

test('broker quotes and complete daily candles use only GET, omit bad ticks and incomplete bars',async()=>{
  const client=brokerClient({id:'fake',secret:'testing'},async(url,o)=>{
    assert.equal(o.method,'GET');
    const u=new URL(url);
    assert.equal(u.origin,'https://api.schwabapi.com');
    if(u.pathname.endsWith('/quotes')){
      assert.equal(u.searchParams.get('symbols'),'TQQQ,QQQ,SPY,MSFT');
      const quote={lastPrice:5,tradeTime:Date.now(),bidPrice:4,askPrice:6,totalVolume:30};
      return Response.json({TQQQ:{realtime:true,quote},QQQ:{quote:{...quote,lastPrice:-1}},MSFT:{quote}});
    }
    const bar={datetime:now,open:10,close:11,high:12,low:8,volume:100};
    return Response.json({symbol:'TQQQ',candles:[bar,{...bar,high:1},{...bar,datetime:Date.now()+86400000}]});
  });
  const q=await client.quotes('fake',['TQQQ','MSFT','bad!']);
  assert.equal(q.TQQQ.bid,4);
  assert.equal(q.MSFT.realtime,false);
  assert.equal(q.QQQ,undefined);
  assert.equal((await client.daily('fake','TQQQ')).length,1);
});

test('cloud state only holds the user settings and note even on old client writes',()=>{
  const state={...freshState(),reviewNote:'keep',preferences:{mask:true,quiet:false}};
  const old={...state,ledger:rows,ledgerSplits:[{}],valuationMarks:[{}],trades:[{}],events:[{}],account:{},mode:'demo'};
  assert.deepEqual(cloudSettings(old),state);
});

test('cloud pricing never substitutes public history or a legacy quote',async()=>{
  const prices={TQQQ:{price:65,realtime:true,at:time}};
  const candle={close:54,at:time};
  const source=schwabSource({view:{status:'connected'},prices,daily:async()=>[candle]});
  const q=await source.market({symbol:'TQQQ'});
  assert.equal(q.price,65);
  assert.deepEqual(q.marks,[{at:time,price:54}]);
  assert.equal(q.dailySource,'Schwab');
  await assert.rejects(source.market({symbol:'QQQ'}));
  const failed=schwabSource({view:{status:'connected'},prices,daily:async()=>{throw Error('offline');}});
  assert.deepEqual((await failed.market({symbol:'TQQQ'})).marks,[]);
});
