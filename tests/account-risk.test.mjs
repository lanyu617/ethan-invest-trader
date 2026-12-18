import test from 'node:test';
import assert from 'node:assert/strict';
import {accountMonitor} from '../src/server/account-monitor.ts';
import {accountRisk,defaults,authorizationClock,parseLimits} from '../src/lib/account-risk.ts';
import {brokerPortfolio} from '../src/lib/broker-portfolio.ts';
import {deliver} from '../src/server/authorization-reminders.ts';
import {relay,quoteUpdate} from '../src/server/schwab-stream.ts';
import {mergedPrices} from '../src/hooks/use-broker-stream.ts';

const now=Date.parse('2026-12-16T19:00Z');
const raw={isClosingOnlyRestricted:false,currentBalances:{marginBalance:0,equity:600,maintenanceRequirement:200,
  equityPercentage:88,accruedInterest:1,maintenanceCall:0,regTCall:0,shortOptionMarketValue:0,longOptionMarketValue:0}};
const account={type:'MARGIN',monitor:accountMonitor(raw,[],now),cash:500,available:800,buyingPower:2000,
  orders:[],positions:[],history:{entries:[]},mismatch:null};
test('interest distinguishes posted charges, other dividends, accrual, corrections and missing data',()=>{
  const t={type:'DIVIDEND_OR_INTEREST',time:new Date(now-86400000).toISOString(),status:'VALID',netAmount:-2.1,description:'MARGIN INTEREST'};
  const x=accountMonitor(raw,[t,{...t,status:'CANCELED'},{...t,description:'DIVIDEND'},{...t,netAmount:22},
    {...t,time:new Date(now-32*86400000).toISOString()}],now);
  assert.equal(x.interest,2.1);assert.equal(x.accrued,1);assert.equal(x.excess,400);
  assert.equal(account.monitor.interest,null);
});
test('margin guard gates account plans and never increases cash using margin buying power',()=>{
  const project=(limits,a=account)=>brokerPortfolio({}, {limits,status:'connected',snapshot:{at:now,accounts:[a]}},now);
  assert.equal(project(defaults).block,null);
  const limits={cashFloor:100,minEquityPct:85,paused:false};
  assert.equal(project(limits).available,400);
  assert.match(project({...limits,minEquityPct:90}).block,/权益/);
  assert.match(project({...limits,paused:true}).block,/暂停/);
  assert.equal(project({...limits,cashFloor:5000}).available,0);
  for(const bad of [{paused:1},{cashFloor:NaN},{cashFloor:-1},{minEquityPct:101}]) assert.equal(parseLimits({...limits,...bad}),null);
  for(const change of [{marginBalance:-5},{closingOnly:true},{maintenanceCall:5},{regTCall:6},{equityPct:null},{inCall:true},{excess:-5}])
    assert.ok(project(defaults,{...account,monitor:{...account.monitor,...change}}).block);
  assert.ok(project(defaults,{...account,monitor:undefined}).block);
  assert.notEqual(project(defaults).state.brokerStamp,project(limits).state.brokerStamp);
});
test('options use New York date, unknown approval stays unknown and a short leg pauses stock plans',()=>{
  const monitor=accountMonitor({...raw,positions:[{instrument:{assetType:'OPTION',symbol:'QQQ   261218P00500000'},shortQuantity:2,marketValue:-20}]},[],now);
  assert.equal(monitor.options[0].dte,2);assert.equal(monitor.optionLevel,null);
  assert.match(accountRisk({...account,monitor}).stops[0],/期权/);
});
test('expiry reminders use original authorization and deduplicate successful device deliveries by stage',async()=>{
  const stage=hours=>authorizationClock(now,now+(168-hours)*3600000).stage;
  assert.deepEqual([25,24,6,0].map(stage),[null,'day','soon','due']);
  const devices=[{endpoint:'device-a'},{endpoint:'device-b'}];
  let calls=0;
  const send=async(_,message)=>{assert.equal(message.tag,'schwab-authorization');return ++calls===2?'failed':'sent';};
  const first=await deliver('day',[],devices,send);
  const next=await deliver('day',first,devices,send);
  await deliver('soon',next,devices,send);
  assert.equal(calls,5);assert.doesNotMatch(JSON.stringify(next),/device-/);
});
test('quote deltas preserve trade timestamp, reject stale trades and respect delay status',()=>{
  const q=quoteUpdate({3:70,35:now,delayed:false},undefined,now);
  assert.equal(q.realtime,true);
  const d=quoteUpdate({1:69.9},q,now);
  assert.equal(d.at,q.at);assert.equal(d.price,70);
  assert.equal(quoteUpdate({3:71},d,now),null);
  assert.equal(quoteUpdate({35:now-5},d,now),null);
  assert.equal(mergedPrices({TQQQ:q},{TQQQ:{...q,realtime:false}}).TQQQ.realtime,true);
});
test('stream rejects unrelated hosts, sends read-only subscriptions, strips private order payloads and closes',async()=>{
  const info={streamerSocketUrl:'wss://streamer-api.schwab.com/ws',schwabClientCorrelId:'private-id',schwabClientCustomerId:'private-user',schwabClientChannel:'chan',schwabClientFunctionId:'func'};
  const sent=[];let closed=false;
  const socket={send:text=>sent.push(JSON.parse(text).requests[0]),close(){closed=true;}};
  const ctrl=new AbortController();
  assert.throws(()=>relay({...info,streamerSocketUrl:'wss://example.org/'},'secret',[],ctrl.signal));
  const stream=relay(info,'secret',['NVDA'],ctrl.signal,()=>socket);
  socket.onopen();
  const receive=msg=>socket.onmessage({data:JSON.stringify(msg)});
  receive({response:[{command:'LOGIN',service:'ADMIN',content:{code:0}}]});
  assert.deepEqual(sent.map(s=>s.command),['LOGIN','SUBS','SUBS']);
  assert.equal(sent[2].parameters.keys,'private-id');
  receive({response:sent.slice(1).map(s=>({...s,content:{code:0}}))});
  receive({data:[{service:'ACCT_ACTIVITY',content:[{1:'private-user',2:'OrderPartialFill',3:'secret'}]},
    {service:'LEVELONE_EQUITIES',content:[{key:'NVDA',3:110,35:Date.now(),delayed:false},{key:'unwanted',3:110,35:Date.now()}]}]});
  ctrl.abort();
  const text=await new Response(stream).text();
  assert.match(text,/部分成交/);assert.match(text,/NVDA/);assert.doesNotMatch(text,/secret|private|unwanted/);assert.ok(closed);
});
