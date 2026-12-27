import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {V2_POLICY,V2_STRATEGIES,studyPeriodsV2} from '../src/research-contract-v2.ts';
import {researchFixture} from './fixtures/research-snapshot.mjs';

// Ignore only this CSS module when exercising the component in Node.
const css=registerHooks({resolve(specifier,context,nextResolve){
  if(specifier==='./research-study-v2.module.css')return {url:'data:text/javascript,export default {}',shortCircuit:true};
  return nextResolve(specifier,context);
}});
const {ResearchStudyV2,readStudyV2,studySync}=await import('../src/components/research-study-v2.tsx').finally(()=>css.deregister());

function fixture(capital=10000,days=21){
  const first=researchFixture(days);
  const {revision,startDay,computedAtUtc,asOfTradingDay,inputHash}=first;
  const values=first.series[0].values.map(([day])=>[day,capital]);
  const periods=studyPeriodsV2(values,values,capital);
  return {...V2_POLICY,symbol:'TQQQ',initialCash:capital,window:days,revision,startDay,computedAtUtc,asOfTradingDay,inputHash,
    series:V2_STRATEGIES.map(id=>({id,version:'1.0.0',equity:capital,returnPct:0,drawdownPct:0,maxDrawdownDays:0,
      volatilityPct:0,sharpe:null,stabilityPct:0,trades:0,costs:0,exposurePct:0,periods,values}))};
}
const read=(capital=10000,days=21,signal=new AbortController().signal)=>readStudyV2(capital,days,signal);

test('the v2 comparison is collapsed by default and contains no previous result',t=>{
  const fetch=t.mock.method(globalThis,'fetch',()=>{throw Error('unexpected');});
  const html=renderToStaticMarkup(createElement(ResearchStudyV2,{base:researchFixture()}));
  assert.match(html,/aria-expanded="false"/);
  assert.match(html,/日线研究对照/);
  assert.doesNotMatch(html,/table|研究本金|假设费用/);
  assert.equal(fetch.mock.callCount(),0);
});

test('each read requests only one authenticated v2 slot and preserves the eight strategies',async t=>{
  const pending=[];
  const fetch=t.mock.method(globalThis,'fetch',async()=>Response.json(pending.shift()));
  for(const amount of [500,2000,10000])for(const days of [21,63,126,252]){
    const body={status:days===21?'stale':'ready',snapshot:fixture(amount,days)};
    pending.push(body);
    assert.deepEqual(await read(amount,days),body);
    const [path,options]=fetch.mock.calls.at(-1).arguments;
    assert.equal(path,'/api/research/v2/latest?symbol=TQQQ&capital='+amount+'&window='+days);
    assert.equal(options.method,'GET');
    assert.equal(options.mode,'same-origin');
    assert.equal(options.credentials,'same-origin');
    assert.equal(options.cache,'no-store');
    assert.equal(options.redirect,'manual');
  }
  assert.equal(fetch.mock.callCount(),12);
});

test('denial, empty results, invalid data and lost requests never expose a previous chart or a fallback',async t=>{
  const snapshot=fixture(),ready={status:'ready',snapshot};
  const replies=[];
  const fetch=t.mock.method(globalThis,'fetch',async()=>replies.shift());
  const wrong=structuredClone(snapshot);
  wrong.series[7].values[0][1]=50;
  const cases=[
    [Response.json(ready),'ready'],
    ...[401,403,302].map(status=>[new Response(null,{status}),'denied']),
    [new Response(null,{status:503}),'unavailable'],
    [Response.json({status:'empty',snapshot:null}),'empty'],
    ...[{...ready,extra:true},{...ready,status:'empty'},...[
      researchFixture(),wrong,fixture(500),fixture(10000,63),{...snapshot,symbol:'QQQ'},
    ].map(snapshot=>({status:'ready',snapshot}))].map(body=>[Response.json(body),'invalid']),
    [Response.json({status:'invalid',snapshot:'x'.repeat(270000)}),'invalid'],
  ];
  for(const [response,status] of cases){
    replies.push(response);
    const value=await read();
    if(status==='ready')assert.deepEqual(value,ready);
    else assert.deepEqual(value,{status});
  }
  assert.deepEqual(await read(501),{status:'invalid'});
  assert.deepEqual(await read(500,22),{status:'invalid'});
  assert.equal(fetch.mock.callCount(),cases.length);
  assert.ok(fetch.mock.calls.every(c=>c.arguments[0]==='/api/research/v2/latest?symbol=TQQQ&capital=10000&window=21'));
});

test('an aborted previous window cannot publish and source alignment ignores capital, window and rendering time',async t=>{
  const pending=Promise.withResolvers();
  t.mock.method(globalThis,'fetch',()=>pending.promise);
  const controller=new AbortController();
  const before=read(10000,21,controller.signal);
  controller.abort();
  pending.resolve(Response.json({status:'ready',snapshot:fixture()}));
  await assert.rejects(before,{name:'AbortError'});
  const first=researchFixture(),second=fixture(500,63);
  assert.equal(studySync(first,second),'与原表同批');
  for(const patch of [{inputHash:'b'.repeat(64)},{revision:2}])
    assert.equal(studySync(first,{...second,...patch}),'数据批次与原表不同');
  assert.equal(studySync(first,{...second,asOfTradingDay:'2026-12-10'}),'截止日与原表不同');
});

test('only an active authorization failure clears the parent history, including manual redirects',async t=>{
  const replies=[];
  t.mock.method(globalThis,'fetch',async()=>replies.shift());
  const onDenied=t.mock.fn();
  const request=controller=>readStudyV2(10000,21,controller.signal,onDenied);
  for(const status of [401,403,302]){
    const prior=onDenied.mock.callCount();
    replies.push(new Response(null,{status}));
    assert.deepEqual(await request(new AbortController()),{status:'denied'});
    assert.equal(onDenied.mock.callCount(),prior+1);
  }
  for(const status of [401,403]){
    const delayed=Promise.withResolvers();
    replies.push(delayed.promise);
    const previous=new AbortController();
    const pending=request(previous);
    previous.abort();
    delayed.resolve(new Response(null,{status}));
    await assert.rejects(pending,{name:'AbortError'});
  }
  replies.push(new Response(null,{status:503}),Response.json({status:'empty',snapshot:null}),
    Response.json({status:'ready',snapshot:fixture()}));
  for(const status of ['unavailable','empty','ready']){
    assert.equal((await request(new AbortController())).status,status);
  }
  assert.equal(onDenied.mock.callCount(),3);
});
