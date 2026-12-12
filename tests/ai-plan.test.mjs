import {test} from 'node:test';
import assert from 'node:assert/strict';
import {riskPlan} from '../src/ai/plan.ts';
import {indicators} from '../src/ai/metrics.ts';
import {validatePlanContent} from '../src/server/ai.ts';
import {parseChart} from '../server/market.mjs';
import {sourcedEvents} from '../src/ai/events.ts';
import {backtest} from '../src/ai/backtest.ts';
import {tradingContext} from '../src/ai/trading-context.ts';
import {DEFAULT_RISK_SETTINGS} from '../src/ai/types.ts';
const now=Date.parse('2026-12-07T17:00:00Z');
function quote(){const bars=Array.from({length:60},(_,i)=>({at:new Date(now-(60-i)*86400000).toISOString(),open:40+i*.1,high:41+i*.1,low:39+i*.1,close:40+i*.1,volume:1000}));return {price:46,at:new Date(now).toISOString(),marks:bars.map(b=>({at:b.at,price:b.close})),bars,splits:[],session:{start:'2026-12-07T14:30:00Z',end:'2026-12-07T21:00:00Z'}};}
function input(){return {cash:10000,assets:10000,positions:[],quotes:{TQQQ:quote(),QQQ:quote()},risk:{maxPositionPct:30,maxLossPct:2,reserveCash:0}};}
test('ATR, volume and risk sizing reserve losses and round shares down',()=>{
 const q=quote();assert.equal(indicators(q,now).atr14Simple,2);assert.equal(indicators(q,now).volumeRatio20,1);
 const p=riskPlan(input(),now);assert.equal(p.action,'conditional_buy');assert.equal(p.stop,42);assert.equal(p.maxShares,48);
 assert(p.maxShares*(p.entry-p.stop+p.entry*.002)<=p.remainingRisk);
 const x=input();x.positions=[{symbol:'QQQ',shares:20}];const held=riskPlan(x,now);assert(held.maxShares<p.maxShares);assert(Math.abs(held.existingRisk-81.84)<1e-9);
});
test('risk, cash and concentration each cap new buys; data gaps fail closed',()=>{
 for(const edit of [x=>{x.cash=0;},x=>{x.assets=null;},x=>{x.positions=[{symbol:'QQQ',shares:100}];},x=>{delete x.quotes.QQQ.bars;},x=>{x.quotes.TQQQ.at='invalid';},x=>{x.quotes.TQQQ.at=new Date(now-21*60000).toISOString();},x=>{delete x.quotes.TQQQ.session;},x=>{x.quotes.TQQQ.bars.pop();}]){const x=input();edit(x);assert.equal(riskPlan(x,now).maxShares,0);}
 const x=input();x.positions=[{symbol:'TQQQ',shares:100}];const p=riskPlan(x,now);assert.equal(p.maxShares,0);assert.equal(p.action,'review_reduce');assert.equal(p.excessPosition,1600);
});

test('active trading permits positions above 30% and full allocation without a forced sell',()=>{
 const x=input();x.risk={...DEFAULT_RISK_SETTINGS};x.positions=[{symbol:'TQQQ',shares:100}];x.cash=5400;
 const p=riskPlan(x,now);assert.equal(p.excessPosition,0);assert.equal(p.action,'conditional_buy');assert(p.maxShares>0);
 const trading=tradingContext({...x,heldShares:100,quote:x.quotes.TQQQ,plan:p},now);
 assert.equal(trading.currentPositionPct,46);assert.equal(trading.scenarios.length,4);
 const full=trading.scenarios.at(-1);assert(full.actualPct>99);assert(full.withinRisk);assert(full.canAddNow);
 assert(full.changeShares*46*1.002<=x.cash);
 x.assets=4600;x.cash=0;
 const held=riskPlan(x,now);assert.equal(held.action,'observe');assert.equal(held.excessPosition,0);
 // Exceeding a stricter risk reference blocks additions, not an automatic sell.
 x.risk.maxLossPct=1;assert.equal(riskPlan(x,now).action,'observe');
});

test('position scenarios respect cash reserves, other holdings, custom caps and missing data',()=>{
 const x=input();x.risk={maxPositionPct:60,maxLossPct:30,reserveCash:2000};x.cash=3000;x.positions=[{symbol:'QQQ',shares:50}];
 const p=riskPlan(x,now), context=tradingContext({...x,heldShares:0,quote:x.quotes.TQQQ,plan:p},now);
 assert.deepEqual(context.scenarios.map(s=>s.targetPct),[25,50,60]);
 for(const s of context.scenarios){assert(s.changeShares*46*1.002<=1000);assert(s.loss>=p.existingRisk);}
 x.quotes.TQQQ.bars=[];const unavailable=riskPlan(x,now);
 assert(tradingContext({...x,heldShares:0,quote:x.quotes.TQQQ,plan:unavailable},now).scenarios.every(s=>s.loss===null&&!s.canAddNow));
});
test('trade ideas size separate pullback and resistance tranches from available whole shares',()=>{
 const x=input();
 function ideas(heldShares) {
   x.positions=heldShares?[{symbol:'TQQQ',shares:heldShares}]:[];
   const plan=riskPlan(x,now);
   return tradingContext({...x,heldShares,quote:x.quotes.TQQQ,plan},now).ideas;
 }
 const flat=ideas(0);
 assert.equal(flat.buy.shares,24);
 assert(Math.abs(flat.buy.price-44.95)<0.011);
 assert.equal(flat.sell.price,null);
 const held=ideas(11.5);
 assert.equal(held.sell.shares,5);
 assert.equal(held.sell.price,46.9);
 assert(held.buy.shares>0 && held.buy.shares<flat.buy.shares);
 const excess=ideas(100);
 assert.equal(excess.sell.shares,35);
 assert.equal(excess.sell.price,46);
 assert.equal(excess.buy.shares,0);
 x.cash=0;
 assert.equal(ideas(1).sell.shares,1);
 assert.equal(ideas(0.9).sell.shares,0);
 x.quotes.QQQ.at=new Date(now-21*60000).toISOString();
 assert.equal(ideas(100).sell.price,null);
 x.quotes.QQQ=quote();
 delete x.quotes.TQQQ.session;
 assert.equal(ideas(100).sell.shares,0);
});
test('split basis is consistent across OHLCV and closes',()=>{
 const q=quote();const expected=indicators(q,now);q.splits=[{at:new Date(now-10*86400000).toISOString(),ratio:2}];
 for(const b of q.bars)if(Date.parse(b.at)<Date.parse(q.splits[0].at)){for(const key of ['open','high','low','close'])b[key]*=2;b.volume/=2;}
 q.marks=q.bars.map(b=>({at:b.at,price:b.close}));const actual=indicators(q,now);assert.equal(actual.atr14Simple,expected.atr14Simple);assert.equal(actual.volumeRatio20,expected.volumeRatio20);
});
test('unsupported action, buy verdict and unknown or mismatched references are rejected',()=>{
 const p=riskPlan({...input(),cash:0},now);const good={action:p.action,evidence:['x'],evidenceRefs:['ACCOUNT'],strategies:[{verdict:'observe'}]};
 assert.equal(validatePlanContent(good,p,['ACCOUNT']),good);
 for(const bad of [{...good,action:'conditional_buy'},{...good,evidenceRefs:['FAKE']},{...good,evidenceRefs:[]},{...good,strategies:[{verdict:'consider'}]}])assert.throws(()=>validatePlanContent(bad,p,['ACCOUNT']));
});
test('provider session end and 2026 early close exclude unfinished daily candles',()=>{
 const data={chart:{result:[{meta:{symbol:'TQQQ',currency:'USD',regularMarketPrice:50,regularMarketTime:Date.parse('2026-11-27T18:01:00Z')/1000},timestamp:[Date.parse('2026-11-27T14:30:00Z')/1000],indicators:{quote:[{open:[49],high:[51],low:[48],close:[50],volume:[1000]}]}}]}};
 assert.equal(parseChart(data).bars[0].at,'2026-11-27T18:00:00.000Z');
 data.chart.result[0].meta.regularMarketTime=Date.parse('2026-11-27T17:59:00Z')/1000;assert.equal(parseChart(data).bars.length,0);
});
test('events require retrieved sources and explicit valid dates without inventing publication time',()=>{
 const sources=[{url:'https://example.com/event',title:'event'}];const e={title:'event',url:sources[0].url,publishedAt:null,eventAt:null};
 assert.deepEqual(sourcedEvents([e],sources,now),[e]);
 assert.deepEqual(sourcedEvents([{...e,url:'https://unverified.com'},{...e,publishedAt:'2027-01-01T00:00:00Z'},{...e,eventAt:'tomorrow'}],sources,now),[]);
});
test('research simulation uses prior bars, includes costs and fills gaps below stops',()=>{
 const bars=quote().bars;const regular=backtest(bars,bars,50);assert(regular.trades>0);assert(regular.final<10000+regular.fills.reduce((n,t)=>n+Math.max(t.pnl,0),0)+1e-8);
 const gap=structuredClone(bars);gap[51]={...gap[51],open:30,high:32,low:29,close:31};const result=backtest(gap,bars,50);
 assert.equal(result.fills[0].reason,'stop');assert(result.fills[0].pnl<0);
 // Future data cannot change already completed trades.
 const changed=structuredClone(bars);changed[58]={...changed[58],open:1,high:2,low:.5,close:1};
 assert.deepEqual(backtest(changed,bars,50).fills.filter(t=>t.at<bars[58].at),regular.fills.filter(t=>t.at<bars[58].at));
});
