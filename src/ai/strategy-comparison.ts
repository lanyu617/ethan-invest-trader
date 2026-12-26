import { isTradingDay, nextDay } from './market-session';
import { accounts, type Performance, type PaperPoint } from './performance-types';
import { derivativeKeys } from './derivative-types';
import { labKeys, labNames } from './strategy-lab';

type Sample={equity:number;trades?:number;fee?:number;aiFee?:number|null};
type Series={name:string;rows:Map<string,Sample>};
export type Horizon=0|30|60|90;
const sum=(values:number[])=>values.reduce((a,b)=>a+b,0);
const paid=(fills:{fee:number}[]|undefined,trades?:number)=>{
  if(trades===0) return 0;
  if(!fills || fills.length!==trades || fills.some(f=>!Number.isFinite(f.fee))) return;
  return sum(fills.map(f=>f.fee));
};

// Keep gaps and days with unknown execution costs distinct from zero activity.
function reviews(p:PaperPoint,detail?:Performance['details'][number]) {
  const micros=p.reviewCostMicros??detail?.decision?.costMicros;
  return micros!=null && Number.isFinite(micros) && micros>=0?micros/1e6:p.reviewed?null:0;
}

function series(data:Performance) {
  const paper=new Map(data.details.map(d=>[d.day,d]));
  const derivatives=new Map(data.derivatives?.details.map(d=>[d.day,d]));
  const short=new Map(data.short?.details.map(d=>[d.day,d]));
  function record<T extends {day:string;closed:boolean}>(name:string,points:T[],pick:(p:T)=>Sample|undefined):Series {
    const rows=new Map<string,Sample>();
    for(const p of points) {
      if(!p.closed || !isTradingDay(p.day)) continue;
      const value=pick(p);
      if(value && Number.isFinite(value.equity)) rows.set(p.day,value);
    }
    return {name,rows};
  }
  const names={hold:'TQQQ 长持',rules:'纯量化',ai:'量化 + AI',option:'临期期权',future:'微型期货'};
  return [
    ...accounts.map(k=>record(names[k],data.points,p=>{
      if(p.incomplete) return;
      const detail=paper.get(p.day);
      const fills=detail?.orders.flatMap(o=>o.account===k&&o.fill?[o.fill]:[]);
      return {equity:p.equity[k],trades:p.trades[k],fee:p.fees?.[k]??paid(fills,p.trades[k]),
        aiFee:k==='ai'?reviews(p,detail):undefined};
    })),
    ...labKeys.map(k=>record(k==='passive'?'实验室长持':labNames[k],data.points,p=>{
      const lab=p.lab;
      if(!lab?.closed || lab.day!==p.day || lab.incomplete || lab.equity[k]==null) return;
      const delta=lab.delta[k];
      return {equity:lab.equity[k],trades:delta==null?undefined:delta?1:0,
        fee:delta===0?0:delta && lab.fill?Math.abs(delta)*lab.fill*.001:undefined};
    })),
    ...derivativeKeys.map(k=>record(names[k],data.derivatives?.points??[],p=>{
      if(p.incomplete[k]) return;
      return {equity:p.equity[k],trades:p.trades[k],fee:p.fees?.[k]??paid(derivatives.get(p.day)?.[k].fills,p.trades[k])};
    })),
    ...(['stock','option'] as const).map(k=>record(k==='stock'?'强势股接力':'指数期权动量',data.short?.points??[],p=>{
      if(p.gaps[k]) return;
      const fills=short.get(p.day)?.[k].fills;
      const trades=p.trades?.[k]??fills?.length;
      return {equity:p.equity[k],trades,fee:p.fees?.[k]??paid(fills,trades)};
    })),
  ];
}

// Work backwards over actual trading days, not array indexes. The extra prior
// close is the baseline and is excluded from trades, costs and daily wins.
function calendar(first:string,last:string,count:number) {
  const days:string[]=[];
  for(let day=last;day>=first && (!count || days.length<=count);day=nextDay(day,-1)){
    if(isTradingDay(day)) days.push(day);
  }
  return days.reverse();
}

export function leaderboard(data:Performance,count:Horizon,netOfAI:boolean) {
  const groups=series(data);
  const dates=[...new Set([...data.points,...data.derivatives?.points??[],...data.short?.points??[]]
    .flatMap(p=>p.closed && isTradingDay(p.day)?[p.day]:[]))].sort();
  // Don't erase an entire completed comparison if the provider posted a
  // later closing marker with no valid valuation in any account.
  const last=dates.findLast(day=>groups.some(g=>g.rows.has(day)));
  const ignored=last?dates.filter(day=>day>last):dates;
  if(!last) return {days:[],rows:[],skipped:[],ignored};
  // For the default common window, keep the longest shared history of groups
  // with at least two usable marks. A newly opened sleeve can't hide the rest.
  const starts=groups.flatMap(g=>g.rows.size>=2 && g.rows.has(last)?
    [[...g.rows].find(([,v])=>v.equity>0)?.[0]??'']:[]).sort();
  const first=count?dates[0]:starts.at(-1)||dates[0];
  const days=calendar(first,last,count);
  const skipped:{name:string;reason:string}[]=[];
  const rows=groups.flatMap(({name,rows:marks})=>{
    const skip=(reason:string)=>{skipped.push({name,reason});return [];};
    const samples=days.flatMap(d=>marks.has(d)?[marks.get(d)!]:[]);
    if(samples.length!==days.length || days.length<2) return skip(samples.length?
      samples.length+' / '+days.length+' 个收盘点':'暂无完整记录');
    const base=samples[0].equity;
    if(base<=0) return skip('期初净值非正');
    let fee:number|null=0,trades:number|null=0,cost:number|null=0,peak=base,prior=base,wins=0,drawdown=0;
    for(const sample of samples.slice(1)){
      if(sample.aiFee===null) cost=null;
      else if(cost!==null) cost+=sample.aiFee??0;
      if(netOfAI && cost===null) return skip('复核费记录不全');
      fee=sample.fee==null || fee===null?null:fee+sample.fee;
      trades=sample.trades==null || trades===null?null:trades+sample.trades;
      const equity=sample.equity-(netOfAI?(cost??0):0);
      peak=Math.max(peak,equity);
      drawdown=Math.min(drawdown,100*(equity/peak-1));
      if(equity>prior) wins++;
      prior=equity;
    }
    return [{name,gain:100*(prior/base-1),drawdown,winRate:100*wins/(days.length-1),trades,fee,
      aiFee:samples[0].aiFee===undefined?undefined:cost}];
  });
  return {days,rows,skipped,ignored};
}

function bucket() {
  return {reviews:0,wins:0,losses:0,avoided:0,missed:0,impact:0};
}
export type Breakdown=ReturnType<typeof bucket>;
function tally(group:Breakdown,p:PaperPoint) {
  group.reviews++;
  // A cancellation that never would have filled is neutral, not a hit.
  if(!p.deferred || p.impact==null || !Number.isFinite(p.impact)) return;
  if(p.impact>0) {group.wins++;group.avoided+=p.impact;}
  if(p.impact<0) {group.losses++;group.missed-=p.impact;}
  group.impact+=p.impact;
}

export function reviewWindow(data:Performance,count:Horizon) {
  const points=data.points.filter(p=>p.closed && isTradingDay(p.day));
  const history=new Map(points.map(p=>[p.day,p]));
  const details=new Map(data.details.map(d=>[d.day,d]));
  const last=points.at(-1);
  if(!last) return null;
  const dates=calendar(points[0].day,last.day,count);
  const baseline=count && dates.length>count ? history.get(dates.shift()!) : undefined;
  const start=baseline?.equity ?? {ai:data.initial,rules:data.initial};
  const initialMissing=!!(count && dates[0]!==points[0].day && (!baseline || baseline.incomplete));
  const total=bucket();
  const split={regime:new Map<string,Breakdown>(),model:new Map<string,Breakdown>(),version:new Map<string,Breakdown>()};
  let gaps=0,cost=0,unknown=0,paidReviews=0;
  let prior=baseline;
  for(const day of dates) {
    const p=history.get(day),detail=details.get(day);
    if(!p || p.incomplete) gaps++;
    if(p){
      const fee=reviews(p,detail);
      if(fee===null) unknown++;
      else {cost+=fee;if(fee>0) paidReviews++;}
      if(!p.incomplete && p.reviewed){
        const add=(groups:Map<string,Breakdown>,key:string)=>{
          if(!groups.has(key)) groups.set(key,bucket());
          tally(groups.get(key)!,p);
        };
        tally(total,p);
        add(split.model,p.reviewModel || detail?.decision?.model || '未记录模型');
        add(split.version,p.version || detail?.version || '未记录版本');
        // Ex-post underlying movement, adjusted for recorded splits only.
        const move=prior && !prior.incomplete && prior.price>0 && p.splitRatio && p.splitRatio>0 ?
          100*(p.price*p.splitRatio/prior.price-1):null;
        add(split.regime,move===null?'缺少可比价格':move>=1?'上涨':move<=-1?'下跌':'震荡');
      }
    }
    prior=p;
  }
  const reliable=!gaps && !initialMissing;
  const difference=reliable?(last.equity.ai-start.ai)-(last.equity.rules-start.rules):null;
  return {total,dates,gaps,initialMissing,cost,unknown,paidReviews,difference,
    net:difference===null||unknown?null:difference-cost,split};
}
