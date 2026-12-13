// node --import tsx scripts/ai-token-profile.mjs
// Synthetic offline comparison. No API, ledger or market fetch.
// Optional isolated reference tokenizer, no change to project dependencies:
// npm install --prefix .local-data/ai/token-tools --ignore-scripts --no-audit --no-fund js-tiktoken@1.0.21
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { indicators } from '../src/ai/metrics.ts';
import { riskPlan } from '../src/ai/plan.ts';
import { tradingContext } from '../src/ai/trading-context.ts';
import { isTradingDay, researchBook } from '../src/ai/research-book.ts';
import { attachResearch, researchPlan } from '../src/ai/research-plan.ts';
import { compactInput } from '../src/server/ai-compact.ts';
import { analysisPayload } from '../src/server/ai.ts';
import { researchSummary } from '../src/server/ai-research.ts';

// Prefer locally installed, bundled encodings. Never load remote vocabularies.
const require = createRequire(new URL('../.local-data/ai/token-tools/package.json',import.meta.url));
function counter() {
  for (const [pkg, fn] of [['js-tiktoken', 'getEncoding'], ['tiktoken', 'get_encoding']]) {
    try {
      const enc = require(pkg)[fn]('o200k_base');
      return { method: pkg + ' o200k_base (reference encoding only)', count: s => enc.encode(s).length };
    } catch { /* no local encoding */ }
  }
  return {
    method: 'lexical proxy, not billed tokens. Count up to 5 ASCII letters, 3 digits, 3 punctuation or whitespace characters, or 1 other Unicode character per unit',
    count: s => s.match(/[A-Za-z]{1,5}|\d{1,3}|[\p{P}\p{S}\s]{1,3}|./gu)?.length ?? 0,
  };
}

function synthetic(symbolCount, withNews) {
  const now = Date.parse('2026-02-24T15:15:00Z'), asOf = new Date(now).toISOString();
  const symbols = ['TQQQ','QQQ','SPY',...Array.from({ length: symbolCount - 3 }, (_, i) => 'TEST' + i)];
  const dates = [];
  for (let d = Date.parse('2026-02-23T21:00:00Z'); dates.length < 253; d -= 86400000) {
    if (isTradingDay(new Date(d).toISOString().slice(0,10))) dates.unshift(new Date(d).toISOString());
  }
  const price = n => +n.toFixed(4);
  const quotes = Object.fromEntries(symbols.map((symbol,j) => {
    const bars = dates.map((at,i) => {
      const close = price(42 + 5 * j + .08 * i + Math.sin(i / 5));
      return { at, open: price(close - .4), high: price(close + .7), low: price(close - .9), close, volume: 18000300 + 15*i + j };
    });
    return [symbol, { price: price(bars.at(-1).close + .17), at: asOf, bars, splits: [], source: 'synthetic',
      marks: bars.map(t => ({ at:t.at, price:t.close })),
      session:{start:'2026-02-24T14:30:00Z',end:'2026-02-24T21:00:00Z'} }];
  }));
  const metrics = {}, evidenceSources = [{id:'ACCOUNT',title:'账户与风险测算',at:asOf}];
  for (const [s,q] of Object.entries(quotes)) {
    const m = indicators(q,now);
    metrics[s] = { price:q.price,quoteAt:q.at,...m,recentCloses:m.recentCloses.slice(['TQQQ','QQQ'].includes(s)?-30:-5) };
    const url = 'https://finance.yahoo.com/quote/'+s+'/';
    evidenceSources.push({id:s+'_QUOTE',title:s+' 最新报价',at:q.at,url},
      {id:s+'_DAILY',title:s+' 完整日线与指标',at:m.asOf,url:url+'history/'});
  }
  const positions = symbols.filter(s=>!['QQQ','SPY'].includes(s)).map((symbol,i) => {
    const shares = i === 0 ? 30 : 1, average = 60 + i;
    return {symbol,shares,average,unrealized:(quotes[symbol].price-average)*shares};
  });
  const risk = {maxPositionPct:100,maxLossPct:30,reserveCash:0};
  const cash = 8000,assets = positions.reduce((n,p)=>n+p.shares*quotes[p.symbol].price,cash);
  const lots = {positions: dates.slice(-3).map(at=>({day:at.slice(0,10),price:60,cost:60,shares:10,
    target:61.8,eligible:true,whole:10})),pending:false,boughtToday:false,proceedsToday:0,closedToday:0};
  const plan = riskPlan({cash,assets,positions,quotes,risk,lots},now);
  const trading = tradingContext({cash,assets,heldShares:30,quote:quotes.TQQQ,risk,plan,lots},now);
  const snapshot = {cash,assets,maxAdditionalBuy:plan.maxAmount,positions};
  const limitations = ['公开行情可能延迟；指标采用拆股调整后的日线收盘价，不含分红。','未接入盘中 OHLCV；没有执行策略回测，不提供预测收益或胜率。'];
  let news='未启用新闻检索。不得描述任何未经提供的当前新闻、利率或事件。';
  if (withNews) {
    const sources = Array.from({length:12},(_,i)=>({id:'NEWS_'+(i+1),title:'示例新闻来源 '+(i+1),
      url:'https://example.invalid/news/synthetic-market-event-'+i,at:asOf}));
    evidenceSources.push(...sources);
    news = JSON.stringify(sources.slice(0,5).map(({url},i)=>({title:'合成测试事件 '+(i+1),url,
      publishedAt:'2026-02-23T09:00:00Z',eventAt:null})));
  } else limitations.push('本次未检索新闻，市场判断仅基于价格与持仓。');
  const common={asOf,focus:'short',metrics,news,evidenceSources,limitations};
  const v3={...common,risk,snapshot,plan,trading};
  const entries=[
    {id:'cash',kind:'cash',at:dates[0],price:cash+positions.reduce((n,p)=>n+p.shares*p.average,0),shares:0,fee:0,note:''},
    ...lots.positions.map((l,i)=>({id:'lot'+i,kind:'buy',at:l.day+'T17:00:00Z',symbol:'TQQQ',
      shares:l.shares,price:l.price,fee:0,note:''})),
    ...positions.slice(1).map((p,i)=>({id:'asset'+i,kind:'buy',at:dates[1],symbol:p.symbol,
      shares:p.shares,price:p.average,fee:0,note:''})),
  ];
  const book=researchBook(entries,quotes.TQQQ,now),v4Risk={...risk,research:true};
  const base=riskPlan({cash,assets,positions,quotes,risk:v4Risk,lots},now);
  const r=researchPlan({book,base,risk:v4Risk,assets,cash,average:positions[0].average,held:30,quotes},now);
  assert.equal(r.status,'normal');
  const v4Plan=attachResearch(base,r);
  const v4Trading=tradingContext({cash,assets,heldShares:30,quote:quotes.TQQQ,risk:v4Risk,plan:v4Plan,research:r,lots},now);
  const v4={...common,risk:v4Risk,snapshot:{...snapshot,maxAdditionalBuy:v4Plan.maxAmount},
    plan:v4Plan,trading:v4Trading,research:researchSummary(r)};
  return {v3,v4};
}

const { method,count } = counter();
const pct = (a,b) => +(100*(1-b/a)).toFixed(1);
const profiles=[];
function measure(data) {
  const before=JSON.stringify(data),after=compactInput(data);
  const rawBytes=Buffer.byteLength(before),compactBytes=Buffer.byteLength(after);
  const rawUnits=count(before),compactUnits=count(after);
  const payload=analysisPayload(after,data.plan,data.evidenceSources);
  const instructions=count(payload.instructions),schema=count(JSON.stringify(payload.text.format));
  const rawTotal=rawUnits+instructions+schema,compactTotal=compactUnits+instructions+schema;
  assert.deepEqual(JSON.parse(after).plan,JSON.parse(before).plan);
  assert(compactBytes<rawBytes);
  return {rawBytes,compactBytes,bytesSavedPct:pct(rawBytes,compactBytes),
    rawUnits,compactUnits,unitsSavedPct:pct(rawUnits,compactUnits),
    instructions,schema,rawTotal,compactTotal,totalSavedPct:pct(rawTotal,compactTotal)};
}
for(const symbols of [3,8,23])for(const news of [false,true]){
  const sample=synthetic(symbols,news);
  const v3=measure(sample.v3),v4=measure(sample.v4);
  profiles.push({symbols,news,v3,v4,legacyToResearchSavedPct:pct(v3.rawTotal,v4.compactTotal)});
}

// Optional local history. Select only aggregate API counters. Suppress
// one-report summaries and never print file names, account data or errors.
function aggregate() {
  const root='.local-data/ai/reports';
  const totals={reports:0,inputTokens:0,outputTokens:0};
  try {
    for(const e of fs.readdirSync(root,{withFileTypes:true})) {
      if(!e.isFile() || !e.name.endsWith('.json')) continue;
      try {
        const {inputTokens,outputTokens}=JSON.parse(fs.readFileSync(root+'/'+e.name,'utf8'));
        if(![inputTokens,outputTokens].every(n=>Number.isSafeInteger(n)&&n>=0)) continue;
        totals.reports++;
        totals.inputTokens+=inputTokens;
        totals.outputTokens+=outputTokens;
      } catch { /* unreadable reports skipped */ }
    }
  } catch { return null; }
  return totals.reports>=2?totals:null;
}
console.log(JSON.stringify({method,scope:'synthetic input + instructions + JSON.stringify(text.format), excluding protocol framing, separate search call, tools and output. Only v4 includes research.',
  profiles,historicalUsageAllCalls:aggregate()},null,2));
