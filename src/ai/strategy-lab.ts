import { newYorkDay } from './market-clock.mjs';
import { isTradingDay, nextDay } from './market-session';
import type { Bar } from '../portfolio';

export const labKeys=['passive','trend','breakout','dip','volatility','recovery'] as const;
export type LabKey=typeof labKeys[number];
export const labNames={passive:'长持基准',trend:'均线趋势',breakout:'区间突破',dip:'回撤分批',volatility:'波动控仓',recovery:'分段回补'};
export const labRules:Record<LabKey,string>={
  recovery:'按近 20 日平均绝对涨跌幅设 30%、60%、90% 上限。跌破 30 日线时保留 10%、20%、30% 底仓。站回 5 日线且单日涨幅达到 3% 时提前回补至上限的三分之二。恢复到 30 日线上方后，每天最多增加 30 个百分点。',
  passive:'从现金起步时，首次用可用资金买入 TQQQ。从持仓快照起步时，保留原有股数和现金。此后一直持有。',
  trend:'10 日均价高于 50 日均价时持有 TQQQ，否则持有现金。',
  breakout:'收盘价突破此前 20 日最高收盘价时买入，跌破此前 10 日最低收盘价时退出。区间内维持原仓位。',
  dip:'相对近 20 日最高收盘价，回撤达到 5%、10%、15% 时分别持有 30%、60%、90%。回升时按同一档位减仓，回撤不足 5% 时清仓。',
  volatility:'取近 20 个交易日涨跌幅绝对值的平均数。低于 2% 持有 90%，2% 至不足 4% 持有 60%，达到 4% 降至 30%。',
};
export const seed=10000;
const feeRate=.001;
const cents=(v:number)=>Math.round(v*100)/100;
type Group<T>=Record<LabKey,T>;
function map<T>(f:(key:LabKey)=>T):Group<T>{
  return Object.fromEntries(labKeys.map(k=>[k,f(k)])) as Group<T>;
}
type Allocation={shares:number;cash:number;target:number};
export type LabBook=Group<Allocation>;
export type LabDay={day:string;open:number;close:number};
export type LabSignal={targets:Group<number>;at:string;prior:string};
export type LabPoint={
  initial?:number;
  otherValue?:number;
  day:string;closed:boolean;incomplete:boolean;equity:Group<number>;book:LabBook;
  delta:Group<number>;fill:number|null;at:string|null;price:number;
};

// Passive holds the imported shares and cash. Until a breakout actually
// occurs, the range strategy also retains the imported allocation.
export function startLab(cash:number,shares:number,price:number):LabBook {
  const exposure=100*shares*price/(cash+shares*price);
  return map(k=>({cash,shares,target:k==='passive'?100:k==='breakout'?exposure:-1}));
}

function priorDay(day:string) {
  let d=nextDay(day,-1);
  while(!isTradingDay(d)) d=nextDay(d,-1);
  return d;
}

// Keep only the most recent uninterrupted block. Never bridge a missing session.
export function closedDays(bars:Bar[],now:number):LabDay[]{
  const rows=bars.filter(b=>Date.parse(b.at)<=now && b.open>0 && b.close>0 &&
    Number.isFinite(b.open) && Number.isFinite(b.close)).map(b=>({
      day:newYorkDay(Date.parse(b.at)),open:b.open,close:b.close,
    })).filter(b=>isTradingDay(b.day)).sort((a,b)=>a.day.localeCompare(b.day));
  let from=rows.length-1;
  while(from>0 && rows[from-1].day===priorDay(rows[from].day)) from--;
  return rows.slice(from);
}

// Signals exclude the execution day, including its opening price.
export function signal(history:LabDay[],day:string,previous?:LabBook):LabSignal|null {
  const window=history.slice(-50);
  if(window.length!==50 || window[49].day!==priorDay(day)) return null;
  const closes=window.map(b=>b.close);
  const average=(a:number[])=>a.reduce((n,v)=>n+v,0)/a.length;
  const last=closes[49];
  const drawdown=1-last/Math.max(...closes.slice(-20));
  const move=average(closes.slice(-20).map((p,i)=>Math.abs(p/closes[29+i]-1)));
  const breakout=last>Math.max(...closes.slice(-21,-1))?100:
    last<Math.min(...closes.slice(-11,-1))?0:previous?.breakout.target??0;
  const cap=move>=.04?30:move>=.02?60:90;
  const rebound=last>=average(closes.slice(-5)) && last>=closes[48]*1.03;
  const prior=previous?.recovery?.target;
  // Existing checkpoints have no recovery sleeve. Seed it on the first valid signal.
  const recovery=last<average(closes.slice(-30)) ? cap/3*(rebound?2:1)
    : Math.min(cap,prior==null || prior<0?cap:prior+30);
  return {prior:window[49].day,at:'',targets:{
    passive:100,trend:average(closes.slice(-10))>average(closes)?100:0,breakout,
    dip:drawdown>=.15-1e-9?90:drawdown>=.10-1e-9?60:drawdown>=.05-1e-9?30:0,
    volatility:cap,recovery,
  }};
}

// Rebalance only when the target changes. All accounts are cash-only and use whole shares.
export function step(day:string,previous:LabBook|undefined,order:LabSignal|null,fill:number|null,
  price:number,closed:boolean,incomplete:boolean,ratio=1,pending=0):LabPoint {
  const delta=map(()=>0);
  const book=map(k=>{
    const before=previous?.[k]??{cash:seed,shares:0,target:-1};
    const shares=before.shares*ratio;
    if(!order || !fill || !Number.isFinite(order.targets[k]) || order.targets[k]===before.target) return {...before,shares};
    const target=order.targets[k];
    const desired=Math.floor((before.cash+shares*fill)*target/(100*fill));
    const requested=Math.min(Math.trunc(desired-shares),Math.floor(before.cash/(fill*(1+feeRate))));
    const change=Math.min(requested,Math.floor(Math.max(0,before.cash-pending)/(fill*(1+feeRate))));
    const cash=cents(before.cash-change*fill-Math.abs(change)*fill*feeRate);
    delta[k]=change;
    // A settlement hold can block the first rebalance. Retry after release.
    return {shares:shares+change,cash,target:change<requested?before.target:target};
  });
  return {day,book,closed,incomplete,price,delta,fill,at:order?.at??null,
    equity:map(k=>cents(book[k].cash+book[k].shares*price))};
}

export function replay(rows:LabDay[],sessions:number) {
  if(rows.length<50+sessions || sessions<=0) return [];
  const points:LabPoint[]=[];
  for(let i=rows.length-sessions;i<rows.length;i++) {
    const {day,open,close}=rows[i], book=points.at(-1)?.book;
    const order=signal(rows.slice(i-50,i),day,book);
    if(!order) return [];
    points.push(step(day,book,order,open,close,true,false));
  }
  return points;
}

// Ex-post labels only. Each return uses the previous block's ending balance.
// No regime result feeds the allocation signal.
export function marketPeriods(points:LabPoint[],key:LabKey) {
  const initial=points[0]?.initial??seed;
  const rows=['急跌反弹','上涨','下跌','震荡'].map(name=>({name,n:0,base:0,strategy:0,wins:0}));
  for(let end=points.length;end>=21;end-=21){
    const before=points[end-22]?.equity;
    const block=points.slice(end-21,end);
    if(block.some(p=>p.incomplete || !p.closed || p.equity[key]==null)) continue;
    const start=before?.passive??initial;
    const equity=block.at(-1)!.equity;
    const base=100*(equity.passive/start-1);
    const strategy=100*(equity[key]/(before?.[key]??initial)-1);
    const low=Math.min(...block.map(p=>p.equity.passive));
    const row=rows[low<=start*.90 && equity.passive>=low*1.1?0:base>=5?1:base<=-5?2:3];
    row.n++; row.base+=base; row.strategy+=strategy;
    if(strategy>base) row.wins++;
  }
  return rows.map(r=>({...r,base:r.base/Math.max(1,r.n),strategy:r.strategy/Math.max(1,r.n)}));
}

export function labStats(points:LabPoint[]) {
  const initial=points[0]?.initial??seed;
  return map(k=>{
    let peak=initial,drawdown=0,trades=0,exposure=0;
    for(const p of points) {
      const equity=p.equity[k];
      if(equity==null) continue;
      peak=Math.max(peak,equity);
      drawdown=Math.min(drawdown,100*(equity/peak-1));
      if(p.delta[k]) trades++;
      if(equity>0) exposure+=100*(p.book[k].shares*p.price+(p.otherValue??0))/equity;
    }
    const equity=points.at(-1)?.equity[k]??initial;
    const samples=points.filter(p=>p.equity[k]!=null).length;
    return {equity,trades,drawdown,exposure:exposure/Math.max(1,samples),gain:100*(equity/initial-1)};
  });
}
