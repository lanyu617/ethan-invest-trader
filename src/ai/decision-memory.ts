import type { AnalysisReport, StrategyAdvice } from './types';
import type { Market } from '../portfolio';
import type { ExecutionStats } from '../lib/execution-review';
import { isTradingDay, nextDay } from './market-session';
import { earlyClose, marketTime, newYorkDay } from './market-clock.mjs';

type Verdict = StrategyAdvice['verdict'];
export type { ExecutionStats } from '../lib/execution-review';
type Phase = 'up'|'down'|'flat';
export const phaseName={up:'上涨',down:'下跌',flat:'震荡'};
export const memoryLimit=365;
type Decision={id:string;planId?:string;at:string;price:number;verdict:Verdict};
type Counts={consider:number;fell:number;avoid:number;rose:number;observe:number;executed:number};
export type MemoryStats={overall:Counts;similar:Counts;phase:Phase|null};
export type MemoryRequest={account?:string;stats:MemoryStats};

export function readDecision(report:AnalysisReport,account?:string):Decision|null {
  if(report.mode!=='short' || report.plan?.marketStatus!=='regular' || !report.plan.tradeDataReady ||
    (report.dataSource==='schwab' && (!account || (report.accountRef??report.dayPlan?.accountRef)!==account)) ||
    (account && report.dataSource!=='schwab'))return null;
  const price=report.research?.quote??report.plan.entry;
  const verdict=report.content?.strategies?.[0]?.verdict;
  if(!price || !verdict || !Number.isFinite(Date.parse(report.createdAt)) ||
    !Number.isFinite(Date.parse(report.quoteAt)) || newYorkDay(Date.parse(report.createdAt))!==newYorkDay(Date.parse(report.quoteAt)))return null;
  return {id:report.id,planId:report.dayPlan?.id,at:report.createdAt,price,verdict};
}

// A separate, bounded local summary outlives the 30 full reports. Never keep
// free text, account numbers, quantities or balances in the decision history.
export function mergeDecisions(stored:unknown, incoming:Decision[]) {
  const byId=new Map<string,Decision>();
  for(const d of [...(Array.isArray(stored)?stored:[]),...incoming]){
    if(!d || typeof d.id!=='string' || typeof d.at!=='string' || !Number.isFinite(Date.parse(d.at)) ||
      !Number.isFinite(d.price) || d.price<=0 || !['consider','avoid','observe'].includes(d.verdict))continue;
    byId.set(d.id,{id:d.id,planId:typeof d.planId==='string'?d.planId:undefined,at:d.at,price:d.price,verdict:d.verdict});
  }
  return [...byId.values()].sort((a,b)=>Date.parse(b.at)-Date.parse(a.at)).slice(0,memoryLimit);
}

function session(day:string,step:1|-1){
  do {day=nextDay(day,step);}while(!isTradingDay(day));
  return day;
}
const bucket=():Counts=>({consider:0,fell:0,avoid:0,rose:0,observe:0,executed:0});

export function decisionMemory(decisions:Decision[],market?:Market|null,execution?:ExecutionStats,now=Date.now()){
  const prices=new Map<string,number>();
  const adjusted=(price:number,time:number)=>price/(market?.splits??[]).reduce((factor,s)=>{
    const date=Date.parse(s.at);
    return (!s.symbol||s.symbol==='TQQQ') && date>time && date<=now?factor*s.ratio:factor;
  },1);
  for(const m of market?.marks??[]){
    const time=Date.parse(m.at);
    if(!Number.isFinite(time) || time>now || !(m.price>0))continue;
    const day=newYorkDay(time);
    if(time===Date.parse(marketTime(day,earlyClose(day)?13:16)))prices.set(day,adjusted(m.price,time));
  }
  const phaseBefore=(day:string):Phase|null=>{
    const to=session(day,-1);
    let from=to;
    for(let i=0;i<5;i++)from=session(from,-1);
    const a=prices.get(from),b=prices.get(to);
    if(!a||!b)return null;
    return b/a>=1.03?'up':b/a<=.97?'down':'flat';
  };
  const phase=phaseBefore(newYorkDay(now));
  const overall=bucket(),similar=bucket();
  const rows=decisions.flatMap(d=>{
    const at=Date.parse(d.at);
    if(!Number.isFinite(at)||at>now)return [];
    const day=newYorkDay(at),regime=phaseBefore(day);
    const end=session(session(session(day,1),1),1),price=prices.get(end);
    const move=price?100*(price/adjusted(d.price,at)-1):null;
    const receipt=d.planId?execution?.[d.planId]:undefined;
    const fill=receipt?.day===day?receipt:undefined;
    if(move!==null){
      for(const group of phase&&phase===regime?[overall,similar]:[overall]){
        group[d.verdict]++;
        if(d.verdict==='avoid'&&move>0)group.rose++;
        if(d.verdict==='consider'&&move<0)group.fell++;
        if(fill?.executed)group.executed++;
      }
    }
    return [{...d,day,end,move,regime,fill}];
  });
  return {rows,stats:{overall,similar,phase}};
}

// Manual inference accepts small aggregate counts only. No plan text, source
// strings, timestamps, identifiers or input prices are sent to the model.
export function parseMemory(raw:unknown):MemoryRequest|undefined {
  if(!raw || typeof raw!=='object')return;
  const {account,stats}=raw as MemoryRequest;
  if(account!==undefined && (typeof account!=='string' || account.length>128))return;
  if(!stats || ![null,'up','down','flat'].includes(stats.phase))return;
  function counts(obj:Counts){
    if(!obj)return;
    const {consider,fell,avoid,rose,observe,executed}=obj;
    const clean={consider,fell,avoid,rose,observe,executed};
    const n=consider+avoid+observe;
    if(!Object.values(clean).every(x=>Number.isSafeInteger(x)&&x>=0) || n>memoryLimit ||
      fell>consider || rose>avoid || executed>n)return;
    return clean;
  }
  const overall=counts(stats.overall),similar=counts(stats.similar);
  if(!overall||!similar || overall.consider+overall.avoid+overall.observe<3 ||
    (Object.keys(overall) as (keyof Counts)[]).some(k=>similar[k]>overall[k]||(!stats.phase&&similar[k]>0)))return;
  return {account,stats:{overall,similar,phase:stats.phase}};
}
