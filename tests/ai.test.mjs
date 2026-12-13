import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { runAnalysis, validateRequest, validateContent, validatePlanContent } from '../src/server/ai.ts';
import { isLegacyReport } from '../src/ai/types.ts';
import { indicators } from '../src/ai/metrics.ts';
import { usageCost } from '../src/server/ai-pricing.ts';
import { TRADE_LEVEL_INSTRUCTIONS } from '../src/ai/trading-instructions.ts';
import { localAiBudget } from '../server/ai-local-budget.mjs';
import { freshState } from '../src/core.ts';

const request = () => ({ requestId: randomUUID(), mode: 'short', news: false, risk: { maxPositionPct: 30, maxLossPct: 2, reserveCash: 0 } });
const content = { summary: '等待条件', regime: '震荡', evidence: ['均线'], portfolio: '现金有限', nextStep: '观察', risks: ['波动风险'], strategies: ['short'].map(kind => ({ kind, verdict: 'observe', reason: '等待', trigger: '确认趋势', exit: '风险条件', invalidation: '趋势失效' })) };
function fixture(overrides = {}) {
  process.env.OPENAI_API_KEY = 'isolated-test-key';
  const db = {}; const saved = freshState();
  saved.ledger = [{ id: 'fund', kind: 'cash', price: 100, shares: 0, fee: 0, at: '2026-01-01T00:00:00Z', note: 'PRIVATE NOTE NEVER SENT' }];
  const quote = { price: 50, at: new Date().toISOString(), source: 'test', marks: [{ price: 45, at: '2026-01-02T21:00:00Z' }], splits: [] };
  let calls = [];
  const deps = {
    store: async (action, args) => action === 'state_get' ? { state: saved, version: 1 } : localAiBudget(db, action, args),
    market: async () => quote,
    fetch: async (url, options) => {
      const body = JSON.parse(options.body); calls.push(body);
      assert(!options.body.includes('PRIVATE NOTE'));
      return Response.json({ status: 'completed', usage: { input_tokens: 1000, output_tokens: 200, input_tokens_details: { cached_tokens: 0 } }, output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({...content,action:JSON.parse(body.input).plan.action,evidenceRefs:['ACCOUNT']}) }] }] });
    }, ...overrides
  };
  return { deps, db, saved, calls };
}
test('only short-term requests and a single short-term strategy are accepted', () => {
  assert.equal(validateRequest(request()).mode, 'short');
  assert.deepEqual(validateContent(content), content);
  for (const mode of ['compare', 'grid', 'long', undefined]) {
    assert.throws(() => validateRequest({ ...request(), mode }));
  }
  for (const strategies of [[], [null], [content.strategies[0], content.strategies[0]], ...['grid', 'long'].map(kind => [{ ...content.strategies[0], kind }])]) {
    assert.throws(() => validateContent({ ...content, strategies }));
  }
  assert.equal(isLegacyReport({ mode: 'short', content }), false);
  assert.equal(isLegacyReport({ mode: 'compare', content }), true);
  // The previous short mode also produced three strategies.
  assert.equal(isLegacyReport({ mode: 'short', content: { ...content, strategies: [...content.strategies, { ...content.strategies[0], kind: 'grid' }] } }), true);
});

test('split-adjusted indicators do not interpret a split as a crash', () => {
  const q = { price: 50, at: '2026-01-04T00:00:00Z', splits: [{ at: '2026-01-03T00:00:00Z', ratio: 2 }], marks: [{ at: '2026-01-01T00:00:00Z', price: 100 }, { at: '2026-01-02T00:00:00Z', price: 100 }, { at: '2026-01-04T00:00:00Z', price: 50 }] };
  const m = indicators(q, Date.parse(q.at)); assert.equal(m.maxDrawdownObservedPct, 0); assert.equal(m.sma20, null); assert.equal(m.rsi14Simple, null);
});
test('fees include cached input, reasoning output and search costs, with long context rates', () => {
  assert.equal(usageCost({ input_tokens: 8000, output_tokens: 2000 }, 0), 36000);
  assert.equal(usageCost({ input_tokens: 1000, output_tokens: 200, input_tokens_details: { cached_tokens: 500 } }, 1), 13050);
  assert.equal(usageCost({ input_tokens: 300000, output_tokens: 1000 }, 0), 1215000);
  assert.equal(usageCost({input_tokens:12000,output_tokens:0,input_tokens_details:{cached_tokens:4000,cache_write_tokens:7000,cache_write_tokens_details:{ttl_30m_tokens:3000,ttl_12h_tokens:4000}}},0),29900);
  assert.throws(()=>usageCost({input_tokens:1000,output_tokens:0,input_tokens_details:{cached_tokens:900,cache_write_tokens:200}},0));
  assert.throws(() => usageCost({ input_tokens: 1, output_tokens: -1 }, 0));
});
test('budget rejects duplicate, concurrent and over-budget requests; unresolved charges persist', () => {
  const db = {}; const a = randomUUID(); const now = Date.parse('2026-12-31T15:59:00Z');
  assert.equal(localAiBudget(db, 'ai_reserve', { request_id: a, amount: 200000 }, now).ok, true);
  assert.equal(localAiBudget(db, 'ai_reserve', { request_id: a, amount: 200000 }, now).reason, 'duplicate');
  assert.equal(localAiBudget(db, 'ai_reserve', { request_id: randomUUID(), amount: 200000 }, now).reason, 'busy');
  localAiBudget(db, 'ai_settle', { request_id: a, amount: 0, outcome: 'uncertain' }, now);
  assert.equal(localAiBudget(db, 'ai_status', {}, now).reserved, 200000);
  // Beijing month boundary, not UTC; old-month fees remain in their month.
  assert.equal(localAiBudget(db, 'ai_status', {}, now + 120000).spent, 0);
  assert.equal(localAiBudget(db, 'ai_status', {}, now + 120000).month, '2027-01');
  db.aiUsage[0].charged = 98900000;
  assert.equal(localAiBudget(db, 'ai_reserve', { request_id: randomUUID(), amount: 200000 }, now).reason, 'budget');
});
test('analysis uses server ledger, settles real usage, and never persists report in expense store', async () => {
  const f = fixture(); const r = request();
  const result = await runAnalysis(r, f.deps);
  assert.equal(result.mode, 'short'); assert.deepEqual(result.content.strategies.map(s => s.kind), ['short']);
  assert.equal(result.snapshot.cash, 100); assert.equal(result.snapshot.maxAdditionalBuy, 0); assert.equal(result.cost, 4000);
  assert.equal(f.db.aiUsage[0].status, 'complete');
  assert(!JSON.stringify(f.db).includes('等待条件')); assert(!JSON.stringify(f.db).includes('PRIVATE'));
  assert.equal(f.calls[0].store, false); assert.equal(f.calls[0].max_output_tokens, 6000); assert.equal(f.calls[0].service_tier, 'default');
  assert(result.trading);assert.equal(result.trading.riskSettings.maxPositionPct,r.risk.maxPositionPct);
  const supplied=JSON.parse(f.calls[0].input);assert(supplied.metrics.SPY);assert(supplied.trading.levels);
  assert.deepEqual(supplied.trading.ideas,result.trading.ideas);
  assert.equal(result.trading.ideas.buy.price,null);
  assert.equal(result.trading.ideas.sell.shares,0);
  assert(f.calls[0].instructions.includes('已有持仓的卖出必须结合趋势'));
  await assert.rejects(runAnalysis(r, f.deps), /已处理/);
  assert.equal(f.calls.length, 1);
});
test('extra price and quantity instructions apply only to actionable cap reviews', async () => {
  const now=Date.now();
  const bars=Array.from({length:60},(_,i)=>({at:new Date(now-(60-i)*86400000).toISOString(),open:40+i*.1,close:40+i*.1,high:41+i*.1,low:39+i*.1,volume:1000}));
  const quote={price:46,at:new Date(now).toISOString(),bars,marks:bars.map(b=>({at:b.at,price:b.close})),splits:[],
    session:{start:new Date(now-60000).toISOString(),end:new Date(now+3600000).toISOString()}};
  for (const funded of [100,10000]) {
    const f=fixture({market:async()=>quote});
    f.saved.ledger[0].price=funded;
    f.saved.ledger[0].at=new Date(now-2*86400000).toISOString();
    f.saved.ledger.push({id:'held',kind:'buy',price:45,shares:1,fee:0,at:new Date(now-86400000).toISOString(),note:'',symbol:'TQQQ'});
    const result=await runAnalysis(request(),f.deps);
    assert.equal(result.plan.version,3);
    assert.equal(result.trading.lots.length,1);
    assert.equal(result.trading.lots[0].target,46.35);
    assert(f.calls[0].instructions.includes('短线滚雪球'));
    assert(!f.calls[0].instructions.includes('第3个交易日'));
    if (funded===10000) {
      assert.equal(JSON.parse(f.calls[0].input).trading.ideas.buy.price,44.52);
      assert.equal(result.trading.ideas.buy.shares,0);
      assert(result.trading.scenarios.every(s=>!s.canAddNow));
    }
    assert.equal(result.plan.action,funded===100?'review_reduce':'conditional_buy');
    assert.equal(f.calls[0].instructions.includes(TRADE_LEVEL_INSTRUCTIONS),funded===100);
  }
});
test('transport failure retains reservation; explicit provider rejection releases it', async () => {
  let f = fixture({ fetch: async () => { throw Error('socket timeout'); } });
  await assert.rejects(runAnalysis(request(), f.deps), /费用仍待确认/);
  assert.equal(f.db.aiUsage[0].charged, null); assert.equal(f.db.aiUsage[0].status, 'uncertain');
  f = fixture({ fetch: async () => new Response('', { status: 401 }) });
  await assert.rejects(runAnalysis(request(), f.deps), /密钥无效/);
  assert.equal(f.db.aiUsage[0].charged, 0);
});
test('invalid structured output is charged and not returned as a report', async () => {
  const f = fixture({ fetch: async () => Response.json({ status: 'completed', usage: { input_tokens: 100, output_tokens: 100 }, output: [{ type: 'message', content: [{ type: 'output_text', text: '{"summary":"bad"}' }] }] }) });
  await assert.rejects(runAnalysis(request(), f.deps), /完整分析/); assert.equal(f.db.aiUsage[0].charged, 1200);
});
test('news call does not contain holdings; search cost survives later analysis rejection', async () => {
  let n = 0;
  const f = fixture({ fetch: async (_url, opts) => {
    const data = JSON.parse(opts.body);
    if (++n === 1) {
      assert(!opts.body.includes('snapshot')); assert(!opts.body.includes('cash')); assert.equal(data.max_tool_calls, 1);
      return Response.json({ status: 'completed', usage: { input_tokens: 100, output_tokens: 100 }, output: [{ type: 'web_search_call', action: { sources: [{ url: 'https://www.federalreserve.gov/', title: 'Fed' }] } }, { type: 'message', content: [{ type: 'output_text', text: '新闻摘要' }] }] });
    }
    return new Response('', { status: 429 });
  } });
  await assert.rejects(runAnalysis({ ...request(), news: true }, f.deps), /额度/);
  assert.equal(f.db.aiUsage[0].charged, 11200); assert.equal(f.db.aiUsage[0].status, 'failed');
});
test('invalid risk, unavailable/stale quote and missing expense store do not call AI', async () => {
  assert.throws(() => validateRequest({ ...request(), risk: { maxPositionPct: 101, maxLossPct: 2, reserveCash: 0 } }));
  const f = fixture({ market: async () => { throw Error('unavailable'); } });
  await assert.rejects(runAnalysis(request(), f.deps), /行情缺失/); assert.equal(f.calls.length, 0); assert.equal(f.db.aiUsage, undefined);
  const g = fixture({ store: async () => { throw Error('db offline'); } });
  await assert.rejects(runAnalysis(request(), g.deps)); assert.equal(g.calls.length, 0);
});
