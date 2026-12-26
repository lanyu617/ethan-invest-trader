import test from 'node:test';
import assert from 'node:assert/strict';
import {isTradingDay,nextDay} from '../src/ai/market-session.ts';
import {labStats,replay} from '../src/ai/strategy-lab.ts';
import {loadHistory} from '../src/components/research-history.ts';
import {researchFixture as fixture} from './fixtures/research-snapshot.mjs';

// Synthetic test input only. No live quotes, session, service or database.
const rows=[];
for(let day='2026-12-11';rows.length<302;day=nextDay(day,-1)){
  if(!isTradingDay(day)) continue;
  rows.unshift({day,open:50+rows.length%7,close:53+rows.length%9});
}
const latest=days=>'/api/research/v1/latest?window='+days;
const daily='/api/performance?series=lab';
const empty={status:'empty',snapshot:null};
function stub(t){
  const calls=[],responses=[],reasons=[];
  t.mock.method(globalThis,'fetch',async (path,options)=>{
    calls.push({path,options});
    const response=responses.shift();
    if(typeof response==='function') return response();
    if(typeof response==='number') return new Response(null,{status:response});
    return Response.json(response);
  });
  const load=(days,manual=false,signal=new AbortController().signal)=>
    loadHistory(days,manual,signal,reason=>reasons.push(reason));
  return {responses,reasons,load,calls,paths:()=>calls.map(c=>c.path)};
}

test('all four cash windows use one authenticated read each, preserving all six series and regimes',async t=>{
  const {load,paths,responses,calls,reasons}=stub(t);
  const windows=[126,21,63,252];
  for(const days of windows){
    const status=days===21?'stale':'ready';
    const snapshot=fixture(days);
    responses.push({status,snapshot});
    const result=await load(days);
    assert.equal(result.kind,'research');
    assert.equal(result.status,status);
    assert.equal(result.points.length,days);
    assert.deepEqual(result.stats,labStats(replay(rows,days)));
    for(const s of snapshot.series){
      assert.deepEqual(result.byKey[s.id].periods,s.periods);
      assert.deepEqual(result.points.map(p=>[p.day,p.equity[s.id]]),s.values);
    }
  }
  assert.deepEqual(paths(),windows.map(latest));
  assert.deepEqual(reasons,[]);
  for(const {options} of calls){
    assert.equal(options.method,'GET');
    assert.equal(options.cache,'no-store');
    assert.equal(options.credentials,'same-origin');
    assert.equal(options.redirect,'manual');
  }
});

test('empty, unavailable, invalid and wrong-window snapshots fall back explicitly, once, after the first read',async t=>{
  const {load,paths,responses,reasons}=stub(t);
  for(const [reply,reason] of [[empty,'empty'],[503,'offline'],[{status:'ready',snapshot:{}},'invalid'],
    [{status:'ready',snapshot:fixture(21)},'invalid']]){
    responses.push(reply,{rows});
    const result=await load(126);
    assert.equal(result.kind,'daily');
    assert.equal(result.reason,reason);
    assert.equal(result.points.length,126);
    assert.deepEqual(paths().slice(-2),[latest(126),daily]);
  }
  assert.deepEqual(reasons,['empty','offline','invalid','invalid']);
  assert.equal(paths().length,8);
});

test('manual details and extended windows go directly to the original replay without silently shortening it',async t=>{
  const {load,paths,responses}=stub(t);
  responses.push({rows},{rows},{rows},{rows},{rows});
  const original=await load(21,true);
  assert.equal(original.reason,'manual');
  assert.deepEqual(original.points,replay(rows,21));
  assert.deepEqual((await load(-1)).points,replay(rows,252));
  for(const days of [504,756,1260]){
    assert.deepEqual(await load(days),{kind:'short',reason:'long',available:252});
  }
  assert.deepEqual(paths(),Array(5).fill(daily));
});

test('long windows and all available days keep their own replay start',async t=>{
  const {load,paths,responses}=stub(t);
  const long=[...rows];
  for(let day=nextDay(rows[0].day,-1);long.length<1320;day=nextDay(day,-1)){
    if(isTradingDay(day)) long.unshift({day,open:80,close:81});
  }
  for(const days of [504,756,1260,-1]){
    responses.push({rows:long});
    const result=await load(days);
    const count=days===-1?1270:days;
    assert.equal(result.kind,'daily');
    assert.equal(result.points.length,count);
    assert.equal(result.points[0].day,long.at(-count).day);
  }
  assert.deepEqual(paths(),Array(4).fill(daily));
});

test('failed identity never returns prior values or starts the fallback',async t=>{
  const {load,paths,responses}=stub(t);
  responses.push({status:'ready',snapshot:fixture(126)},401,403,empty,401);
  assert.equal((await load(126)).kind,'research');
  for(let i=0;i<3;i++) assert.deepEqual(await load(126),{kind:'unauthorized'});
  assert.deepEqual(paths(),[latest(126),latest(126),latest(126),latest(126),daily]);
});

test('a superseded request cannot start a late fallback',async t=>{
  const {load,paths,responses}=stub(t);
  const controller=new AbortController();
  const pending=Promise.withResolvers();
  responses.push(()=>pending.promise,{status:'ready',snapshot:fixture(63)});
  const previous=load(126,false,controller.signal);
  controller.abort();
  assert.equal((await load(63)).snapshot.window,63);
  pending.resolve(Response.json(empty));
  await assert.rejects(previous,{name:'AbortError'});
  assert.deepEqual(paths(),[latest(126),latest(63)]);
});

test('failed or discontinuous legacy data cannot turn into a flat chart',async t=>{
  const {load,responses}=stub(t);
  responses.push(503,503,empty,{rows:rows.filter((_,index)=>index!==280)});
  assert.deepEqual(await load(21),{kind:'failed',reason:'offline'});
  assert.deepEqual(await load(21),{kind:'failed',reason:'empty'});
});

test('a network outage cannot leak a snapshot or masquerade as a zero return',async t=>{
  const {load,paths,responses}=stub(t);
  const offline=()=>{throw new TypeError('offline');};
  responses.push(offline,{rows},offline,offline);
  assert.equal((await load(126)).kind,'daily');
  assert.deepEqual(await load(126),{kind:'failed',reason:'offline'});
  assert.deepEqual(paths(),[latest(126),daily,latest(126),daily]);
});
