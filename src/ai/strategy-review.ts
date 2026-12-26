import { isTradingDay, nextDay } from './market-session';
import { earlyClose, marketTime, newYorkDay } from './market-clock.mjs';
import { labKeys, labStats, seed, step, type LabKey, type LabPoint } from './strategy-lab';
import type { historyReview } from './history-review';
import type { PaperPoint } from './performance-types';
import { timeWeighted, type Valuation } from '../lib/portfolio-returns';

type Series=Pick<LabPoint,'day'|'equity'>;
type Review=NonNullable<ReturnType<typeof historyReview>>;
const pct=(n:number,base:number)=>100*(n/base-1);
function median(values:number[]){
  if(!values.length)return null;
  const a=values.slice().sort((x,y)=>x-y);
  return (a[(a.length-1)>>1]+a[a.length>>1])/2;
}

function scoreBlocks({blocks}:Review,key:LabKey){
  const wins=blocks.filter(p=>p.stats[key].gain>p.stats.passive.gain).length;
  const positive=blocks.filter(p=>p.stats[key].gain>0).length;
  const bounded=blocks.filter(p=>p.stats[key].drawdown>=-10-1e-9).length;
  const score=blocks.length>=3?Math.round((positive*40+wins*30+bounded*30)/blocks.length):null;
  return {wins,positive,bounded,score};
}

export function stabilityRanks(report:Review){
  const ranked=labKeys.map(key=>({key,score:scoreBlocks(report,key).score,rank:0}));
  ranked.sort((a,b)=>(b.score??-1)-(a.score??-1));
  ranked.forEach((row,i)=>{row.rank=i && ranked[i-1].score===row.score?ranked[i-1].rank:i+1;});
  return ranked;
}

export function rollingSummary(points:Series[],key:LabKey){
  let worst:{from:string;to:string;gain:number}|null=null;
  const rolling:number[]=[];
  for(let i=20;i<points.length;i++){
    const gain=pct(points[i].equity[key],points[i-21]?.equity[key]??seed);
    rolling.push(gain);
    if(!worst||gain<worst.gain)worst={from:points[i-20].day,to:points[i].day,gain};
  }
  return {worst,median21:median(rolling)};
}

// Overlapping windows describe the distribution, never the sample size.
export function stability(points:Series[],report:Review,key:LabKey,against:LabKey){
  const {blocks}=report;
  const gaps=blocks.map(p=>p.stats[key].gain-p.stats[against].gain);
  const phases=report.groups.map(({phase,count})=>{
    const sample=blocks.filter(p=>p.phase===phase);
    return {phase,count,wins:sample.filter(p=>p.stats[key].gain>p.stats[against].gain).length,
      positive:sample.filter(p=>p.stats[key].gain>0).length};
  });
  const previous=blocks.slice(1);
  const recent=previous.length>=2?{
    start:blocks[0].from,end:blocks[0].to,gain:blocks[0].stats[key].gain,
    priorMedian:median(previous.map(p=>p.stats[key].gain))!,
  }:null;
  return {...scoreBlocks(report,key),...rollingSummary(points,key),phases,blocks:blocks.length,recent,
    pairedWins:gaps.filter(n=>n>0).length,medianSpread:median(gaps),worstSpread:gaps.length?Math.min(...gaps):null};
}

function nextSession(day:string){
  do{day=nextDay(day);}while(!isTradingDay(day));
  return day;
}

// Compare only the common contiguous tail of finished, fully marked days.
// Rebase each account at the starting close, excluding first-day trades.
export function commonLab(points:LabPoint[]){
  const closed=points.filter(p=>p.closed);
  const active=labKeys.filter(k=>closed.filter(p=>!p.incomplete&&p.equity[k]>0).length>=2);
  const last=closed.at(-1);
  if(!last||!active.includes('passive'))return null;
  let first=closed.length;
  while(first>0){
    const p=closed[first-1];
    if(p.incomplete||!isTradingDay(p.day)||!active.every(k=>Number.isFinite(p.equity[k])&&p.equity[k]>0)||
      first<closed.length&&nextSession(p.day)!==closed[first].day)break;
    first--;
  }
  const series=closed.slice(first);
  if(series.length<2)return null;
  const base=series[0].equity;
  const stats=labStats(series.slice(1));
  for(const key of active){
    let peak=base[key],drawdown=0;
    for(const point of series.slice(1)){
      peak=Math.max(peak,point.equity[key]);
      drawdown=Math.min(drawdown,pct(point.equity[key],peak));
    }
    stats[key]={...stats[key],gain:pct(last.equity[key],base[key]),drawdown};
  }
  return {series,stats,base,active,skipped:closed.length-series.length};
}

export type Trial={
  id:string;created:string;left:LabKey;right:LabKey;weight:number;
  version:string;start:string;end:string;days:number;
  median21:number|null;worst21:number|null;gain:number;
};
export function readTrials(data:unknown):Trial[]{
  if(!Array.isArray(data))return [];
  return data.filter(t=>t && typeof t.id==='string' && typeof t.created==='string' &&
    typeof t.start==='string' && typeof t.end==='string' && t.start<=t.end && t.end<'2200' && isTradingDay(t.end) &&
    t.created>='2000' && t.created<'2200' && Number.isInteger(t.days) && t.days>0 &&
    Number.isFinite(Date.parse(t.created)) && labKeys.includes(t.left) && labKeys.includes(t.right) &&
    [25,50,75,100].includes(t.weight)&&typeof t.version==='string' && Number.isFinite(t.gain) &&
    [t.median21,t.worst21].every(n=>n===null||Number.isFinite(n))).slice(0,12);
}

// A prospective sleeve uses only signals generated by the existing live
// simulation after the user froze the rule. It starts with its own cash,
// follows the recorded targets and pays the same whole-share trading costs.
export function trialReplay(trial:Trial,points:PaperPoint[]){
  const first=nextSession([trial.end,newYorkDay(Date.parse(trial.created))].sort()[1]);
  let expected=first;
  const series:LabPoint[]=[];
  const versions=new Set<string>();
  for(const p of points){
    if(p.day<first||!p.closed)continue;
    const lab=p.lab;
    const stop=()=>({first,series,versions,missing:expected});
    if(p.day!==expected||!lab?.closed||lab.incomplete||lab.day!==p.day||!(lab.price>0)||
      !lab.fill||lab.fill<=0||!lab.at||!(p.splitRatio && p.splitRatio>0))return stop();
    const a=lab.book?.[trial.left]?.target,b=lab.book?.[trial.right]?.target;
    const target=trial.weight===100?a:(a*trial.weight+b*(100-trial.weight))/100;
    if(!Number.isFinite(target)||target<0||target>100)return stop();
    const targets=Object.fromEntries(labKeys.map(k=>[k,k==='passive'?100:target])) as LabPoint['equity'];
    versions.add(p.version || '未记录版本');
    series.push(step(p.day,series.at(-1)?.book,{at:lab.at,prior:'',targets},lab.fill,lab.price,true,false,p.splitRatio));
    expected=nextSession(p.day);
  }
  return {first,series,versions,missing:null};
}

// Rebase to the preceding actual close. Require all subsequent closes and
// neutralise funding, so isolated holes cannot create apparent alpha.
export function actualReturn(ledger:Valuation[],days:string[]){
  if(!days.length)return null;
  const first=ledger.findIndex(p=>p.day===days[0]);
  if(first<1)return null;
  const prior=ledger[first-1];
  if(nextSession(prior.day)!==days[0] || prior.totalAssets===null || prior.totalAssets<=0)return null;
  const interval=ledger.slice(first,first+days.length);
  const atClose=(p:Valuation)=>Date.parse(p.at)===Date.parse(marketTime(p.day,earlyClose(p.day)?13:16));
  if(!atClose(prior)||interval.length!==days.length||interval.some((p,i)=>!atClose(p)||p.day!==days[i]))return null;
  return timeWeighted(interval,prior).at(-1)??null;
}

// The first common close is the basis. Keep shorter live histories visible,
// but compare to a rolling 21-day reference only after 21 full intervals.
export function liveComparison(common:NonNullable<ReturnType<typeof commonLab>>,key:LabKey,ledger:Valuation[]){
  const recent=common.series.slice(-22);
  const [base,...interval]=recent;
  const last=interval.at(-1)!;
  const gain=pct(last.equity[key],base.equity[key]);
  const actual=actualReturn(ledger,interval.map(p=>p.day));
  return {start:base.day,end:last.day,count:interval.length,gain,actual,difference:actual===null?null:gain-actual};
}
