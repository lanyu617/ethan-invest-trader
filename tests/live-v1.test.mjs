import test from 'node:test';
import assert from 'node:assert/strict';
import { historyDue,loadMarketPages,marketScope,mergeHistory,repairSymbols } from '../src/lib/market-pages.ts';
import { marketTime } from '../src/ai/market-clock.mjs';
import { marketPage } from '../src/server/endpoints.ts';
import { pendingRefresh } from '../src/hooks/use-schwab.ts';
import { reconciliation } from '../src/server/schwab-history.ts';
import { crossing,deliverMinute } from '../src/server/minute-alerts.ts';
import { runPaperMinute } from '../src/server/paper-minute.ts';
import { parseAlerts,shouldNotify } from '../src/lib/alert-rules.ts';
import { freshState,decodeState } from '../src/core.ts';

const day='2026-12-22';
const now=Date.parse(marketTime(day,11,20))+5000;
const at=(d,h=16)=>marketTime('2026-12-'+d,h);
const mark=(d,price=91)=>({at:at(d),price});
function market(...marks){
  return {at:at(22,11),price:95,marks,splits:[],source:'嘉信实时',dailySource:'Schwab'};
}
const initial=market(mark(17),mark(18),mark(21));
const patch={...market(mark(17),mark(21)),assets:{QQQ:market()}};
const before={scope:'a',market:{...initial,assets:{QQQ:initial,SPY:initial}}};
const result={market:patch,scope:'a',gaps:['QQQ','SPY'],missing:2};

test('an empty, omitted, intermediate or stale holding close triggers a retry, but holidays and weekends do not',()=>{
  assert.deepEqual(repairSymbols(initial,[],now),[]);
  assert.equal(historyDue(patch,now-30*60000,now),true);
  assert.deepEqual(repairSymbols(patch,['SPY'],now),['SPY','TQQQ','QQQ']);
  assert.deepEqual(repairSymbols(market(mark(17),mark(18)),[],now),['TQQQ']);
  assert.deepEqual(repairSymbols(market({at:at(24,13),price:99},{at:at(28),price:100}),[],Date.parse(at(29,10))),[]);
});

test('repairs only carry verified closes, reject mismatched accounts and avoid mixing prices across corporate adjustments',()=>{
  const restored=mergeHistory(before,result);
  assert.deepEqual(restored.marks,initial.marks);
  assert.deepEqual(restored.assets.QQQ.marks,initial.marks);
  assert.equal(restored.assets.SPY.source,'嘉信历史收盘');
  assert.equal(restored.assets.SPY.at,mark(21).at);
  assert.equal(restored.assets.SPY.price,91);
  assert.equal(mergeHistory({...before,scope:'other'},result),patch);
  assert.equal(mergeHistory(before,{...result,scope:undefined}),patch);
  const revised=market(mark(17,82),mark(21));
  assert.deepEqual(mergeHistory(before,{...result,market:revised},['TQQQ']).marks,revised.marks);
  assert.equal(mergeHistory(before,result,['QQQ']).assets.SPY,initial);
  assert.deepEqual(patch.assets.QQQ.marks,[]);
});

test('targeted repair accepts only current and previously traded symbols, forcing a new bar request',async()=>{
  const broker={authorized:100,snapshot:{at:now,accounts:[{id:'a',positions:[{symbol:'AAA'}],
    history:{entries:[{kind:'sell',symbol:'BBB'}]}}]}};
  assert.notEqual(marketScope(broker),marketScope({...broker,authorized:200}));
  const reads=[];
  const source={broker,
    market:async({symbol,force})=>{reads.push({symbol,force});return initial;},
    historical:async(symbol,force)=>{reads.push({symbol,force});return initial;}};
  const {market,missing,scope}=await loadMarketPages(()=>marketPage(source,0,[],['AAA','BBB']),()=>true);
  assert.equal(missing,0);
  assert.equal(scope,marketScope(broker));
  assert.deepEqual(Object.keys(market.assets),['AAA','BBB']);
  assert.deepEqual(reads,[{symbol:'AAA',force:true},{symbol:'BBB',force:true}]);
  await assert.rejects(()=>marketPage(source,0,[],['XXX']),/账户已更新/);
  assert.equal(reads.length,2);
  const pages=[{next:10,snapshotAt:1,scope:'a',price:1},{snapshotAt:1,scope:'b',assets:{BAD:initial}},
    {snapshotAt:1,scope:'b',price:3}];
  const final=await loadMarketPages(async()=>pages.shift(),()=>true);
  assert.equal(final.scope,'b');
  assert.equal(final.market.assets?.BAD,undefined);
});

test('two fill notifications while a request is active share one follow-up, and logout cancels queued work',async()=>{
  const pending=pendingRefresh();
  const tasks=[pending.request(),pending.request()];
  let calls=0;
  pending.drain(async()=>{calls++;return true;});
  assert.deepEqual(await Promise.all(tasks),[true,true]);
  assert.equal(calls,1);
  const stopped=pending.request();
  pending.drain();
  assert.equal(await stopped,undefined);
});

test('cash and position imbalances are reported together, including missing symbols and shorts',()=>{
  const entry={id:'1',kind:'cash',shares:0,price:100,fee:0,note:'',at:at(17,10)};
  const ledger={entries:[entry,{...entry,id:'2',kind:'buy',price:12,shares:2,at:at(17,11)}]};
  const report=reconciliation(ledger,74,[{symbol:'QQQ',long:3,short:1}],now);
  assert.ok(report.mismatch);
  assert.deepEqual(report.differences.map(d=>[d.symbol,d.delta]),[['',-2],['QQQ',3],['TQQQ',-2]]);
  assert.equal(report.differences[1].short,1);
  assert.equal(reconciliation(ledger,76,[{symbol:'TQQQ',long:2,short:0}],now).mismatch,null);
  assert.equal(reconciliation({...ledger,incomplete:true},74,[],now).differences.length,0);
});

const rules=parseAlerts({mode:'minute',above:105,below:90,move:null,cooldown:3});
const candle=(n=0,close=104,low=100,high=106)=>({
  at:new Date(Math.floor(now/60000)*60000+(n-1)*60000).toISOString(),open:104,close,low,high
});
const quote={price:104,at:new Date(now).toISOString(),realtime:true,close:100};

test('minute alerts are opt-in, separate from scheduled pushes and survive settings round trips',()=>{
  for(const alerts of [{mode:'hits',above:1,below:null,move:null},rules]){
    const state=freshState();
    state.preferences.alerts=alerts;
    assert.deepEqual(decodeState(JSON.stringify(state)).preferences.alerts,alerts);
  }
  assert.equal(shouldNotify(rules,'trigger',true,true),false);
  assert.throws(()=>parseAlerts({...rules,above:null,below:null}));
  for(const bad of [0,1.5,121,'5'])assert.throws(()=>parseAlerts({...rules,cooldown:bad}));
  assert.equal(parseAlerts({...rules,cooldown:undefined}).cooldown,15);
});

test('high/low touch, rearm, independent cooldowns and out-of-order protection',()=>{
  let state;
  function run(row,count){
    const result=crossing(rules,row,100,state);
    state=result.state;
    assert.equal(result.hits.length,count);
  }
  run(candle(0,105),1);
  run(candle(3,106),0);
  run(candle(4,104),0);
  run(candle(5),1);
  run(candle(6),0);
  run(candle(7,90,89),1);
  run(candle(8,104,89),1);
  assert.equal(crossing(rules,candle(7),100,state),null);
  assert.equal(crossing(rules,candle(8),100,state),null);
  assert.equal(crossing(rules,candle(9,105,101,99),100,state),null);
  const change={...rules,above:null,below:null,move:6};
  assert.equal(crossing(change,candle(),null).hits.length,0);
  assert.equal(crossing(change,candle(),100).hits.length,1);
});

test('minute delivery requires a timely session, real-time feed, completed bar and atomic reservation; masks prices',async()=>{
  const sent=[],expired=[];
  let reserved=0;
  const io={commit:async()=>++reserved===1?{masked:true,devices:[{endpoint:'ok'},{endpoint:'gone'}]}:null,
    send:async(device,message)=>{sent.push(message);return device.endpoint==='gone'?'expired':'sent';},
    remove:async(_,endpoint)=>expired.push(endpoint)};
  const run=(stamp=now,trade=quote,bar=candle())=>deliverMinute('owner','ticket',{rules,revision:null},stamp,trade,[bar],100,io);
  await run(now,{...quote,realtime:false});
  await run(now,{...quote,at:new Date(now-120001).toISOString()});
  await run(now,quote,candle(1));
  await run(now,quote,candle(-2));
  await run(Date.parse(at(25,10)));
  assert.equal(reserved,0);
  await run();await run();
  assert.equal(sent.length,2);
  assert.deepEqual(expired,['gone']);
  assert.doesNotMatch(sent[0].body+sent[0].title,/105|106|TQQQ|\$/);
});

test('minute checks can still fire when simulations fail, share bars and never require a model or second feed',async()=>{
  let reads=0,alerts=0;
  const deps={now:()=>now,readOrigin:async()=>null,
    feed:async()=>({view:{status:'login'},prices:{TQQQ:quote},daily:async()=>assert.fail('daily call'),
      minutes:async()=>{reads++;return [candle()];}}),
    paper:async(_,tick,__,bars)=>{await bars(day,now);throw Error('storage failed');},
    short:async()=>{throw Error('outage');},derivatives:async()=> 'idle'};
  const notify={read:async()=>({rules,revision:null}),deliver:async(_owner,_ticket,_rules,_time,_quote,rows)=>{
    assert.deepEqual(rows,[candle()]);alerts++;
  }};
  const result=await runPaperMinute('owner',now,deps,'token',notify);
  assert.equal(result.short,'failed');
  assert.equal(result.paper,'failed');
  assert.equal(alerts,1);
  assert.equal(reads,1);
  await runPaperMinute('owner',now,deps,undefined,notify);
  assert.equal(alerts,1);
});
