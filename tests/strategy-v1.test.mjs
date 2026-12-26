import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { freshState } from '../src/core.ts';
import { localAiBudget } from '../server/ai-local-budget.mjs';
import { runAnalysis, validateRequest } from '../src/server/ai.ts';
import { commonLab, stability, stabilityRanks, trialReplay, actualReturn, readTrials, liveComparison } from '../src/ai/strategy-review.ts';
import { leaderboard } from '../src/ai/strategy-comparison.ts';
import { loadHistory } from '../src/components/research-history.ts';
import { decisionMemory, mergeDecisions, parseMemory, readDecision } from '../src/ai/decision-memory.ts';
import { marketTime, earlyClose } from '../src/ai/market-clock.mjs';
import { labKeys, step } from '../src/ai/strategy-lab.ts';
import { isTradingDay, nextDay } from '../src/ai/market-session.ts';
import { historyReview } from '../src/ai/history-review.ts';

const days=[];
for(let day='2026-01-02';days.length<100;day=nextDay(day))if(isTradingDay(day))days.push(day);
const close=d=>marketTime(d,earlyClose(d)?13:16);
const group=fn=>Object.fromEntries(labKeys.map(k=>[k,fn(k)]));
function sample(i,price=100) {
  const day=days[i],order={at:marketTime(day,10),prior:days[i-1],targets:group(k=>k==='dip'?0:100)};
  return step(day,undefined,order,100,price,true,false);
}
const approximate=(a,b)=>assert(Math.abs(a-b)<1e-8);
test('stability uses non-overlapping session blocks, flags a rolling loss crossing a boundary, and withholds short scores',()=>{
  const points=days.slice(0,63).map((day,i)=>({day,equity:group(k=>k==='trend'?(i===10?12500:i===31?8000:10100):10000),closed:true,incomplete:false}));
  const stats=rows=>stability(rows,historyReview(rows,labKeys,10000,isTradingDay),'trend','passive');
  const s=stats(points);
  assert.equal(s.blocks,3);
  assert.equal(s.wins,1);
  assert.equal(s.pairedWins,1);
  assert.equal(s.medianSpread,0);
  approximate(s.worst.gain,-36);
  assert.equal(s.worst.from,days[11]);
  assert.equal(s.worst.to,days[31]);
  assert.equal(s.score,33);
  const ranks=stabilityRanks(historyReview(points,labKeys,10000,isTradingDay));
  assert.equal(ranks[0].key,'trend');
  assert.equal(ranks.at(-1).rank,2);
  assert.equal(s.recent.start,days[42]);
  assert.equal(stats(points.slice(0,42)).score,null);
  assert.equal(stats(points.slice(0,20)).worst,null);
});

test('manual fill reconstruction preserves all snapshot dates or rejects the mismatched replay',async t=>{
  const rows=days.map(day=>({day,open:100,close:101}));
  t.mock.method(globalThis,'fetch',async path=>{
    assert.equal(path,'/api/performance?series=lab');
    return Response.json({rows});
  });
  const read=dates=>loadHistory(21,dates,new AbortController().signal,()=>{});
  const dates=days.slice(55,76);
  const data=await read(dates);
  assert.equal(data.kind,'daily');
  assert.equal(data.reason,'aligned');
  assert.deepEqual(data.points.map(p=>p.day),dates);
  assert.equal((await read(days.slice(48,69))).kind,'unaligned');
  rows.splice(61,1);
  assert.equal((await read(dates)).kind,'unaligned');
});

test('live comparison excludes a late sleeve, gaps, unclosed days, and first-close cash changes',()=>{
  const points=days.slice(0,7).map((_,i)=>sample(i));
  delete points[0].equity.recovery;
  points[1].incomplete=true;
  points[6].closed=false;
  points[2].equity.trend=20000;
  const comparable=commonLab(points);
  assert.deepEqual(comparable.series.map(p=>p.day),days.slice(2,6));
  approximate(comparable.stats.trend.gain,100*(points[5].equity.trend/20000-1));
  assert.equal(comparable.stats.trend.trades,3);
  assert.equal(commonLab(points.filter((_,i)=>i!==4)),null);
  assert.equal(commonLab([points[2]]),null);
});

test('rankings reject stale nested lab dates and explicitly exclude a closing day with no valuations',()=>{
  const points=days.slice(0,4).map((day,i)=>({day,incomplete:i===3,closed:true,
    trades:{hold:0,rules:0,ai:0},equity:{hold:100+i,rules:100,ai:100},lab:{...sample(i),day:i===2?days[1]:day,incomplete:i===3}}));
  const report=leaderboard({points,details:[]},0,false);
  assert.deepEqual(report.days,days.slice(0,3));
  assert.deepEqual(report.ignored,[days[3]]);
  assert.equal(report.rows.length,3);
});

test('live simulation and actual comparison use the same 21 intervals, not the entire historical window',()=>{
  const market=days.slice(0,30).map((_,i)=>sample(i,90+i));
  const actual=days.slice(0,30).map((day,i)=>({day,at:close(day),total:i,totalAssets:100+i,deposits:100,withdrawals:0}));
  const result=liveComparison(commonLab(market),'trend',actual);
  assert.equal(result.start,days[8]);
  assert.equal(result.end,days[29]);
  assert.equal(result.count,21);
  approximate(result.gain,100*(market[29].equity.trend/market[8].equity.trend-1));
  approximate(result.actual,100*(129/108-1));
  assert.equal(liveComparison(commonLab(market),'trend',actual.slice(9)).difference,null);
});

const trial={id:'x',created:marketTime(days[0],10),left:'trend',right:'dip',weight:50,version:'test',
  start:'2025-11-01',end:days[0],days:21,gain:1,median21:1,worst21:0};
test('independent trial freezes its start date, trades whole shares after selection, honors splits and stops at first missing close',()=>{
  const paper=days.slice(0,5).map((day,i)=>({day,version:i<3?'v1':'v2',closed:true,lab:sample(i,i>=2?50:100),splitRatio:i===2?2:1}));
  const {first,series,versions}=trialReplay(trial,paper);
  assert.deepEqual([...versions],['v1','v2']);
  assert.equal(first,days[1]);
  assert.equal(series.length,4);
  assert.equal(series[0].book.trend.shares,50);
  assert.equal(series[0].equity.trend,9995);
  assert.equal(series[1].book.trend.shares,100);
  assert.equal(series.at(-1).equity.trend,9995);
  assert.equal(trialReplay(trial,paper.toSpliced(2,1)).missing,days[2]);
  assert.equal(trialReplay({...trial,created:marketTime(days[3],16)},paper).series.length,1);
  paper[2].lab.incomplete=true;
  assert.equal(trialReplay(trial,paper).series.length,1);
  assert.deepEqual(readTrials([{...trial,weight:20},trial]),[trial]);
});

test('actual results require full common closes, excluding deposits from returns',()=>{
  const ledger=days.slice(0,3).map((day,i)=>({day,at:close(day),total:i*10,totalAssets:(i?200:100)+10*i,deposits:i?200:100,withdrawals:0}));
  approximate(actualReturn(ledger,days.slice(1,3)),10);
  assert.equal(actualReturn(ledger,[days[0]]),null);
  assert.equal(actualReturn([ledger[0],ledger[2]],[days[2]]),null);
  ledger[2].at=marketTime(days[2],13);
  assert.equal(actualReturn(ledger,days.slice(1,3)),null);
});

test('decision memory isolates broker accounts, retains only small data, and compares exactly three subsequent sessions',()=>{
  const report={id:'simple',mode:'short',dataSource:'schwab',createdAt:marketTime(days[7],11),
    quoteAt:marketTime(days[7],11),dayPlan:{accountRef:'a',id:'plan'},plan:{entry:100,marketStatus:'regular',tradeDataReady:true},
    content:{strategies:[{verdict:'consider'}],summary:'not saved'}};
  assert.equal(readDecision(report,'b'),null);
  assert.equal(readDecision(report),null);
  const item=readDecision(report,'a');
  assert.equal(item.price,100);
  const rows=mergeDecisions([{...item,note:'not saved'}],[item]);
  assert.equal(rows.length,1);
  assert(!JSON.stringify(rows).includes('not saved'));
  const marks=days.slice(0,12).map((day,i)=>({at:close(day),price:i>=9?48:100}));
  const market={marks,splits:[{at:marketTime(days[9],9),ratio:2}]};
  const result=decisionMemory(rows,market,{plan:{day:days[7],executed:1}},Date.parse(close(days[11])));
  assert.equal(result.stats.overall.fell,1);
  assert.equal(result.stats.overall.executed,1);
  assert.equal(result.rows[0].regime,'flat');
  approximate(result.rows[0].move,-4);
  assert.equal(decisionMemory(rows,market,{},Date.parse(close(days[9]))).rows[0].move,null);
  assert.equal(decisionMemory(rows,{...market,marks:marks.toSpliced(10,1)}).rows[0].move,null);
  assert.equal(parseMemory({stats:result.stats}),undefined);
});

test('manual model receives only aggregate counters when selected, never prior text, identity or unmatched account history',async()=>{
  const all={consider:1,fell:1,avoid:2,rose:0,observe:0,executed:1};
  const stats={overall:all,similar:all,phase:'flat'};
  const request={requestId:randomUUID(),mode:'short',news:false,risk:{maxPositionPct:10,maxLossPct:10,reserveCash:0},
    memory:{stats:{...stats,secret:'private-text',overall:{...all,secret:'private-text'}}}};
  assert.deepEqual(validateRequest(request).memory.stats,stats);
  assert.equal(parseMemory({stats:{...stats,phase:'instructions'}}),undefined);
  assert.equal(parseMemory({stats:{...stats,overall:{...all,fell:10}}}),undefined);
  const db={},state=freshState();
  const old=process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY='mock';
  const calls=[];
  try {
    const deps={market:async()=>({at:new Date().toISOString(),price:10,source:'fixture',marks:[],splits:[]}),
      store:async(action,args)=>action==='state_get'?{state}:localAiBudget(db,action,args),
      fetch:async(_,options)=>{
        const input=JSON.parse(JSON.parse(options.body).input);
        calls.push(input);
        const content={summary:'test',regime:'test',evidence:['test'],evidenceRefs:['ACCOUNT'],portfolio:'test',nextStep:'test',
          risks:['test'],action:input.plan.action,strategies:[{kind:'short',verdict:'observe',reason:'test',trigger:'test',exit:'test',invalidation:'test'}]};
        return Response.json({status:'completed',usage:{input_tokens:1000,output_tokens:200},output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(content)}]}]});
      }};
    await runAnalysis(request,deps);
    await runAnalysis({...request,requestId:randomUUID(),memory:{account:'private-account',stats}},deps);
    assert.equal(calls.length,2);
    assert.deepEqual(calls[0].decisionHistory,stats);
    assert.equal(calls[1].decisionHistory,undefined);
    assert(!JSON.stringify(calls).includes('private-'));
  }finally{if(old===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=old;}
});
