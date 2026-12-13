import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {runAnalysis,validateRequest} from '../src/server/ai.ts';
import {freshState} from '../src/core.ts';
import {isTradingDay} from '../src/ai/research-book.ts';

const now=Date.parse('2026-12-09T17:00:00Z');
function setup(t,verdict='consider'){
  t.mock.method(Date,'now',()=>now);
  const key=process.env.OPENAI_API_KEY, model=process.env.OPENAI_MODEL;
  process.env.OPENAI_API_KEY='isolated-test-key';
  delete process.env.OPENAI_MODEL;
  t.after(()=>{
    if(key===undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY=key;
    if(model!==undefined) process.env.OPENAI_MODEL=model;
  });
  const calls=[],actions=[];
  const state=freshState();
  state.ledger=[{id:'fund',kind:'cash',at:'2026-01-05T16:00:00Z',price:10000,shares:0,fee:0,note:'DO_NOT_DISCLOSE'}];
  const bars=[];
  for(let time=now-86400000;bars.length<60;time-=86400000){
    const d=new Date(time).toISOString().slice(0,10);
    if(isTradingDay(d)) bars.unshift({at:d+'T21:00:00Z',open:100,high:102,low:98,close:100,volume:500});
  }
  const quote={price:100,at:new Date(now).toISOString(),source:'test',splits:[],bars,marks:bars.map(b=>({at:b.at,price:b.close})),
    session:{start:'2026-12-09T14:30:00Z',end:'2026-12-09T21:00:00Z'}};
  const request={mode:'short',news:false,requestId:randomUUID(),risk:{research:true,maxPositionPct:100,maxLossPct:30,reserveCash:0}};
  const deps={market:async()=>quote,store:async action=>{
    actions.push(action);
    if(action==='state_get')return {state};
    if(action==='ai_reserve')return {ok:true};
    if(action==='ai_settle')return true;
    if(action==='ai_status')return {remaining:98900000};
    throw Error('Unexpected store action');
  },fetch:async(_,options)=>{
    const body=JSON.parse(options.body);
    calls.push(body);
    assert(!options.body.includes('DO_NOT_DISCLOSE'));
    if (body.tools) {
      assert(!options.body.includes('portfolio'));
      const sources=Array.from({length:14},(_,i)=>({url:'https://example.org/'+i,title:'Source '+i}));
      const events=[{url:sources.at(-1).url,publishedAt:null,eventAt:null,title:'测试事件'}];
      return Response.json({status:'completed',usage:{input_tokens:500,output_tokens:80},
        output:[{type:'web_search_call',action:{sources}},{type:'message',content:[{type:'output_text',text:JSON.stringify({events})}]}]});
    }
    const report={summary:'简述',regime:'震荡',evidence:['账户情况'],evidenceRefs:['ACCOUNT'],portfolio:'关注回撤',
      risks:['波动风险'],nextStep:'核对',reason:'测试',verdict};
    return Response.json({status:'completed',usage:{input_tokens:3500,output_tokens:900},output:[{type:'message',
      content:[{type:'output_text',text:JSON.stringify(report)}]}]});
  }};
  return {deps,actions,calls,request,quote};
}

test('rule preview runs without key, billing reservation or model and rejects mixed modes',async t=>{
  const {deps,actions,calls,request}=setup(t);
  delete process.env.OPENAI_API_KEY;
  const input={...request,preview:true};
  for(const update of [{news:true},{preview:1},{risk:{...request.risk,research:1}},{risk:{...request.risk,staged:true}},
    {risk:{...request.risk,research:false}}])assert.throws(()=>validateRequest({...input,...update}));
  const result=await runAnalysis(validateRequest(input),deps);
  assert.deepEqual(actions,['state_get']); assert.equal(calls.length,0);
  assert.equal(result.research.status,'normal');
  assert.equal(result.research.buyShares,65); assert.equal(result.research.orders.length,5);
  assert(!('budget' in result)); assert(!('content' in result));
  assert.equal(Date.parse(result.expiresAt),now+15*60000);
});

test('paid interpretation preserves the same ladder and does not request mechanical text or ledger details',async t=>{
  const {deps,actions,calls,request}=setup(t);
  const preview=await runAnalysis({...request,preview:true},deps);
  const report=await runAnalysis(request,deps);
  assert.deepEqual(actions,['state_get','state_get','ai_reserve','ai_settle','ai_status']);
  assert.deepEqual(preview.research,report.research);
  assert.equal(report.plan.version,4);assert(!report.plan.cycle);
  assert.equal(report.snapshot.maxAdditionalBuy,preview.research.reserved);
  assert.equal(report.content.action,'conditional_buy'); assert.match(report.content.strategies[0].trigger,/逐|五档/);
  const payload=JSON.parse(calls[0].input);
  assert.equal(payload.research.available,9000);assert(!payload.research.orders);assert(!payload.research.lots);
  assert(!calls[0].text.format.schema.required.includes('strategies'));
  assert.equal(report.cost,16000);
});

test('AI deferral suppresses all incremental sizes across exported data',async t=>{
  const {deps,request}=setup(t,'observe');
  const report=await runAnalysis(request,deps);
  assert.equal(report.content.action,'observe');assert.equal(report.plan.maxShares,0);
  assert.equal(report.snapshot.maxAdditionalBuy,0);assert.equal(report.trading.ideas.buy.shares,0);
  assert.equal(report.research.reserved,0);assert.equal(report.research.buyShares,0);
  assert(report.research.orders.every(g=>g.orders.every(o=>o.shares===0)));
  assert(report.trading.scenarios.every(s=>!s.canAddNow));
});

test('invalid override cannot enable buys outside market hours',async t=>{
  const {deps,actions,request,quote}=setup(t);
  delete quote.session;
  const preview=await runAnalysis({...request,preview:true},deps);
  assert.equal(preview.research.buyShares,0);assert.equal(preview.research.status,'blocked');
  await assert.rejects(runAnalysis(request,deps),/未获得完整分析/);
  assert.equal(actions.at(-1),'ai_settle');
});

test('news search uses no private context and preserves cited sources beyond first twelve',async t=>{
  const {deps,request,calls}=setup(t);
  const report=await runAnalysis({...request,news:true},deps);
  assert.deepEqual(calls.map(c=>c.model),['gpt-6.2-sol','gpt-6.2-sol']);
  assert.equal(report.model,calls[1].model);
  const analysis=JSON.parse(calls[1].input);
  assert.equal(analysis.news[0].sourceId,'NEWS_1');
  assert.equal(report.sources[0].url,'https://example.org/13');
  assert.equal(report.inputTokens,4000);assert.equal(report.outputTokens,980);
  assert.equal(report.searches,1);assert.equal(report.cost,27800);
});
