import { earlyClose, marketTime, newYorkDay } from '../ai/market-clock.mjs';
import { isTradingDay, nextDay } from '../ai/market-session';
import type { PaperPoint } from '../ai/performance-types';
import { hasPeriodOpening, isCash, marketFor, periodKey, periods, tradeDay,
  type Entry, type Market, type history, type value } from '../portfolio';

export type Valuation = ReturnType<typeof history>[number];
type Balance = Pick<ReturnType<typeof value>,'total'|'totalAssets'|'deposits'|'withdrawals'>;
type Flow = {day:string; amount:number};
export type RateBasis = 'nav'|'twr'|'xirr'|'cost';
export const rateNames = {nav:'净值回报',twr:'TWR',xirr:'XIRR',cost:'买入成本'} as const;
export const rateNotes = {
  nav:'净值回报 = 扣除出入金影响的盈利 ÷（期初净值 + 期间累计入金）。提款加回期末净值，卖出再买入不增加分母。',
  twr:'时间加权收益率。按美东日期逐日连乘，入金视作日初到账，提款视作日末转出。缺少期间估值时留空。',
  xirr:'资金加权年化回报。按实际出入金日期和期末净值折算，每年 365 天。不足 30 天或无法确定唯一回报率时留空。',
  cost:'原累计口径。累计盈利除以历次买入支出，每次重新买入都会增加分母。',
} as const;

export function capitalReturn(prior:Balance|undefined,end:Balance) {
  if(end.totalAssets===null || end.total===null || prior?.totalAssets===null || prior?.total===null)return null;
  const capital=(prior?.totalAssets??0)+end.deposits-(prior?.deposits??0);
  if(!(capital>0))return null;
  return (end.total-(prior?.total??0))/capital*100;
}

export function capitalPeriods(points:Valuation[],period:string,entries:Entry[]){
  const rows=periods(points,period,entries);
  let index=-1, opening:Valuation|undefined;
  for(const [i,p] of points.entries()){
    if(rows[index]?.key!==periodKey(p.day,period)){opening=points[i-1];index++;}
    rows[index].rate=rows[index].complete?capitalReturn(opening,p):null;
  }
  return rows;
}

// Chain only adjacent, funded intervals. A missing intermediate valuation
// cannot be treated as a zero return or silently reset an inception return.
export function timeWeighted(points:Balance[],opening?:Balance){
  let product:number|null=1;
  let prev=opening;
  return points.map(point=>{
    const r=capitalReturn(prev,point);
    const idle=point.total===0 && !point.deposits && !point.withdrawals && !prev?.total;
    if(!idle){
      if(product===null||r===null||r < -100||point.totalAssets===null||point.totalAssets<0)product=null;
      else product*=1+r/100;
    }
    prev=point;
    return idle||product===null||!Number.isFinite(product)?null:(product-1)*100;
  });
}

// Solve in log(1 + r), so rates below -100% are unreachable. Require one
// change in the signs of the cumulative balances (followed by the final
// cash flow). This also covers partial withdrawals and later contributions
// while principal remains invested, without choosing among ambiguous roots.
export function xirr(flows:Flow[]){
  const byDay=new Map<string,number>();
  for(const {day,amount} of flows){
    if(!Number.isFinite(amount)||!Number.isFinite(Date.parse(day)))return null;
    byDay.set(day,(byDay.get(day)??0)+amount);
  }
  const cash=[...byDay].filter(([,v])=>Math.abs(v)>1e-8).sort(([a],[b])=>a.localeCompare(b));
  if(cash.length<2||cash[0][1]>=0||cash.at(-1)![1]<=0)return null;
  const base=Date.parse(cash[0][0]);
  const rows=cash.map(([d,v])=>({t:(Date.parse(d)-base)/86400000,v}));
  const span=rows.at(-1)!.t;
  if(span<30)return null;
  let balance=0,paidOut=false;
  for(const row of rows.slice(0,-1)){
    if(paidOut&&row.v<0)return null;
    balance+=row.v;
    if(balance>1e-8)paidOut=true;
  }
  function npv(logRate:number){
    let total=0;
    for(const {v,t} of rows)total+=v*Math.exp(-logRate*(t-(logRate<0?span:0))/365);
    return total;
  }
  let low=-30,high=30;
  if(npv(low)<0||npv(high)>0)return null;
  for(let i=0;i<72;i++){
    const mid=(low+high)*.5;
    if(npv(mid)>0)low=mid;else high=mid;
  }
  return 100*Math.expm1((low+high)*.5);
}

export function fundedRate(entries:Entry[],start:string,end:string,closing:number|null,prior?:Valuation,until?:string){
  if(closing===null||closing<0||prior?.totalAssets===null)return null;
  const flows:Flow[]=prior?[{day:prior.day,amount:-prior.totalAssets!}]:[];
  for(const e of entries)if(isCash(e.kind)){
    const day=tradeDay(e);
    // A late transfer on the opening day belongs to the next interval.
    const time=Date.parse(e.at);
    if(prior?time<=Date.parse(prior.at):day<start)continue;
    if(until?time>Date.parse(until):day>end)continue;
    flows.push({day,amount:e.kind==='cash'?-e.price:e.price});
  }
  flows.push({day:end,amount:closing});
  return xirr(flows);
}

export function currentReturn(method:RateBasis,entries:Entry[],points:Valuation[],b:ReturnType<typeof value>,today:string){
  if(method==='cost')return b.rate;
  if(method==='nav')return capitalReturn(undefined,b);
  if(method==='xirr')return fundedRate(entries,'',today,b.totalAssets);
  // Replace today's preliminary mark rather than counting today's flow twice.
  const earlier=points.at(-1)?.day===today?points.slice(0,-1):points;
  return timeWeighted([...earlier,b]).at(-1)??null;
}

export function yearCurve(points:Valuation[],entries:Entry[],year:string,metric:string){
  const prior=points.findLast(p=>p.day<year);
  const selected=points.filter(p=>p.day.startsWith(year));
  const valid=hasPeriodOpening(prior,year+'-01-01',entries.length?tradeDay(entries[0]):'');
  const twr=metric==='twr'?timeWeighted(selected,prior):[];
  return selected.map((p,index)=>{
    const amount=p.total===null||!valid?null:p.total-(prior?.total??0);
    const cost=(prior?.marketValue??0)+p.bought-(prior?.bought??0);
    const n=amount===null?null:metric==='amount'?amount:metric==='twr'?twr[index]:
      metric==='rate'?capitalReturn(prior,p):cost>0?amount/cost*100:null;
    const gapReason=!valid?'缺少年初估值，无法计算当年收益':p.gapReason;
    return {day:p.day,n,gapReason};
  });
}

export const benchLabels={live:'实盘',TQQQ:'TQQQ',QQQ:'QQQ',SPY:'SPY',rules:'纯量化',ai:'量化 + AI'} as const;
export type Benchmark = Exclude<keyof typeof benchLabels,'live'>;
const close=(day:string)=>Date.parse(marketTime(day,earlyClose(day)?13:16));
const positive=(n:number|undefined):n is number=>n!==undefined&&Number.isFinite(n)&&n>0;

// Keep immutable daily maps separate from the changing live tick. No portfolio
// records are retained. Prices are split-normalized and exclude distributions.
const indexCache=new WeakMap<Market['marks'],{splits:Market['splits'];series:Map<string,number>}>();
function prices(market:Market|null,symbol:string){
  const q=marketFor(market,symbol);
  if(!q)return new Map<string,number>();
  const cached=indexCache.get(q.marks);
  const fresh=!cached||cached.splits!==q.splits;
  const series=fresh?new Map<string,number>():cached.series;
  function add(target:Map<string,number>,m:Market['marks'][number]){
    const t=Date.parse(m.at);
    if(!Number.isFinite(t)||!positive(m.price))return;
    const day=newYorkDay(t);
    if(t!==close(day)||target.has(day))return;
    const factor=q!.splits.reduce((n,s)=>Date.parse(s.at)>t?n*s.ratio:n,1);
    if(positive(factor))target.set(day,m.price/factor);
  }
  if(fresh){
    for(const mark of q.marks)add(series,mark);
    indexCache.set(q.marks,{series,splits:q.splits});
  }
  const live=Date.parse(q.at);
  if(Number.isFinite(live)&&live===close(newYorkDay(live))&&!series.has(newYorkDay(live))){
    const copy=new Map(series);
    add(copy,q);
    return copy;
  }
  return series;
}

function metrics(key:keyof typeof benchLabels,levels:number[]){
  let high=1,drawdown=0;
  const returns:number[]=[];
  const values=levels.map((v,i)=>{
    high=Math.max(high,v);
    drawdown=Math.min(drawdown,(v/high-1)*100);
    if(i)returns.push(v/levels[i-1]-1);
    return (v-1)*100;
  });
  const mean=returns.reduce((s,v)=>s+v,0)/returns.length;
  const volatility=returns.length<2?null:
    Math.sqrt(returns.reduce((s,v)=>s+(v-mean)**2,0)/(returns.length-1)*252)*100;
  return {key,values,gain:values.at(-1)!,drawdown,volatility};
}

export function benchmarkComparison(points:Valuation[],market:Market|null,paper:PaperPoint[],selected:Benchmark[],count=0){
  const simulated=paper.filter(p=>p.closed&&!p.incomplete);
  const series=selected.map(k=>({
    key:k,levels:k==='rules'||k==='ai'?new Map(simulated.map(p=>[p.day,p.equity[k]])):prices(market,k)
  }));
  const dates=new Map(points.map(p=>[p.day,p]));
  const ordered:Valuation[]=[];
  let cut=false;
  // Use a common uninterrupted set of actual US closes for all lines.
  // Never treat a multi-session jump as a one-day volatility observation.
  for(let i=points.length-1;i>=0;i--){
    const row=points[i];
    if(!isTradingDay(row.day))continue;
    const valid=Date.parse(row.at)===close(row.day)&&positive(row.totalAssets??undefined)&&row.total!==null&&
      series.every(s=>positive(s.levels.get(row.day)));
    if(ordered.length){
      let next=nextDay(row.day);
      while(!isTradingDay(next))next=nextDay(next);
      if(!valid||dates.get(next)!==ordered.at(-1)){cut=true;break;}
    }
    if(!valid)continue;
    ordered.push(row);
    if(count&&ordered.length>=count+1)break;
  }
  if(ordered.length<2)return null;
  ordered.reverse();
  const live=timeWeighted(ordered.slice(1),ordered[0]);
  if(live.some(v=>v===null))return null;
  const actual=metrics('live',[1,...live.map(v=>1+v!/100)]);
  const rows=[actual,...series.map(({key,levels})=>{
    const base=levels.get(ordered[0].day)!;
    return metrics(key,ordered.map(p=>levels.get(p.day)!/base));
  })];
  return {days:ordered.map(p=>p.day),cut,rows:rows.map(row=>({...row,excess:actual.gain-row.gain}))};
}
