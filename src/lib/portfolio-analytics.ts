import { earlyClose, marketTime } from '../ai/market-clock.mjs';
import { isTradingDay } from '../ai/market-session';
import { periods, tradeDay, type Entry, type Sale } from '../portfolio';
import { allocation, tradeStats } from './portfolio-review';
import type { Valuation } from './portfolio-returns';
import type { investmentReport } from './portfolio-report';

const cashFlow=()=>({
  deposits:0,withdrawals:0,bought:0,sold:0,dividends:0,interest:0,margin:0,
  adjustment:0,unknown:0,unclassified:0,fees:0,transactions:0,
});
type Flow=ReturnType<typeof cashFlow>;

function addCash(flow:Flow,e:Entry){
  switch(e.kind){
    case 'cash':flow.deposits+=e.price;break;
    case 'cash-out':flow.withdrawals+=e.price;break;
    case 'buy':flow.bought+=e.amount??(e.price*e.shares+e.fee);break;
    case 'sell':flow.sold+=e.amount??(e.price*e.shares-e.fee);break;
    case 'dividend':flow.dividends+=e.price-e.fee;break;
    case 'income':
      // These are explicit labels from broker normalization. A generic cash
      // posting cannot establish which security paid it or the type of interest.
      if(e.note==='分红')flow.dividends+=e.price;
      else if(e.note==='利息')flow.interest+=e.price;
      else if(e.note==='融资利息')flow.margin+=e.price;
      else if(e.note==='嘉信现金调账')flow.adjustment+=e.price;
      else {flow.unknown+=e.price;flow.unclassified++;}
      break;
    case 'split':return;
  }
  flow.fees+=e.fee;
  flow.transactions++;
}
function summarized(f:Flow){
  const net=f.deposits-f.withdrawals;
  // Fees are already part of each fill's net amount or net distribution.
  return {...f,net,cashChange:net+f.sold-f.bought+f.dividends+f.interest+f.margin+f.adjustment+f.unknown};
}

export function fundingLedger(entries:Entry[]){
  const monthly=new Map<string,Flow>(), transfers=new Map<string,number>();
  const all=cashFlow();
  for(const e of entries){
    if(e.kind==='split')continue;
    const day=tradeDay(e),month=day.slice(0,7);
    const group=monthly.get(month)??cashFlow();
    addCash(group,e);
    addCash(all,e);
    monthly.set(month,group);
    if(e.kind==='cash'||e.kind==='cash-out'){
      transfers.set(day,(transfers.get(day)??0)+(e.kind==='cash'?e.price:-e.price));
    }
  }
  return {
    ...summarized(all),transfers,
    months:[...monthly].sort(([a],[b])=>b.localeCompare(a)).map(([month,flow])=>({month,...summarized(flow)})),
    recovery:all.deposits>0?all.withdrawals/all.deposits*100:null,
  };
}

// Historical valuations and ledger entries are immutable. Reuse their
// New York clock calculations as the latest broker tick changes.
const validCloses=new WeakMap<Valuation,boolean>();
function closed(p:Valuation){
  const cached=validCloses.get(p);
  if(cached!==undefined)return cached;
  const result=isTradingDay(p.day)&&Date.parse(p.at)>=Date.parse(marketTime(p.day,earlyClose(p.day)?13:16));
  validCloses.set(p,result);
  return result;
}

export function capitalHistory(points:Valuation[],transfers:Map<string,number>){
  // Include transfers on weekends or after the last quote in the funding
  // series without manufacturing portfolio prices on those days.
  const dates=new Set([...points.map(p=>p.day),...transfers.keys()]);
  let running=0,started=false;
  const invested=[...dates].sort().flatMap(day=>{
    if(transfers.has(day))started=true;
    running+=transfers.get(day)??0;
    return started?[{day,n:running}]:[];
  });
  const profit=points.map(p=>({day:p.day,n:p.total,gapReason:p.gapReason}));
  const assets=points.map(p=>({day:p.day,n:p.totalAssets,gapReason:p.gapReason}));
  let observed=0,idle=0,used=0;
  for(const p of points){
    const ratio=allocation(p);
    if(ratio===null||!closed(p))continue;
    used+=ratio;
    observed++;
    if(!p.shares)idle++;
  }
  return {invested,profit,assets,observed,idle,averageUsage:observed?used/observed:null};
}

const sessions=['盘前','开盘首小时','盘中','收盘前一小时','盘后','时段未知'] as const;
const durations=['不足 1 天','1 至不足 7 天','7 至不足 30 天','30 天及以上'] as const;
function saleSession(e:Entry,day:string){
  if(e.datePrecision==='day'||!isTradingDay(day))return 5;
  const t=Date.parse(e.at),hour=3600000;
  const start=Date.parse(marketTime(day,9,30)),end=Date.parse(marketTime(day,earlyClose(day)?13:16));
  return t<start?0:t<start+hour?1:t<end-hour?2:t<=end?3:4;
}
const tradeTimes=new WeakMap<Entry,{day:string;session:number}>();
function tradeTime(e:Entry){
  const cached=tradeTimes.get(e);
  if(cached)return cached;
  const day=tradeDay(e);
  const value={day,session:e.kind==='sell'?saleSession(e,day):5};
  tradeTimes.set(e,value);
  return value;
}
const mean=(total:number,count:number)=>count?total/count:null;
function summarizeGroup(label:string,rows:Sale[]){
  const count=rows.length;
  const total=rows.reduce((v,s)=>v+s.profit,0);
  return {label,count,average:mean(total,count),winRate:tradeStats(rows).winRate};
}

export function tradingBehavior(entries:Entry[],sales:Sale[],year:string){
  const held=durations.map(()=>[] as Sale[]),timing=sessions.map(()=>[] as Sale[]);
  const activity=new Map<string,{buys:number;sells:number;profit:number}>();
  const monthly=(month:string)=>{
    if(!activity.has(month))activity.set(month,{buys:0,sells:0,profit:0});
    return activity.get(month)!;
  };
  for(const e of entries){
    if(e.kind!=='buy')continue;
    const {day}=tradeTime(e);
    if(day.startsWith(year))monthly(day.slice(0,7)).buys++;
  }
  // saleResults supplies a chronological sequence across all securities.
  const selected:Sale[]=[];
  let gains=0,losses=0,gainDays=0,lossDays=0,streak=0,best=0;
  for(const s of sales){
    const {day,session}=tradeTime(s.entry);
    if(!day.startsWith(year))continue;
    selected.push(s);
    const {daysHeld:days,profit}=s;
    held[days<1?0:days<7?1:days<30?2:3].push(s);
    timing[session].push(s);
    const row=monthly(day.slice(0,7));
    row.sells++;
    row.profit+=profit;
    if(profit>=.005){
      gains+=profit;
      gainDays+=days;
      best=Math.max(best,++streak);
    }else streak=0;
    if(profit<=-.005){losses+=profit;lossDays+=days;}
  }
  const stats=tradeStats(selected);
  return {
    ...stats,best,activity,
    averageGain:mean(gains,stats.wins),averageLoss:mean(losses,stats.losses),
    gainDays:mean(gainDays,stats.wins),lossDays:mean(lossDays,stats.losses),
    holding:held.map((rows,i)=>summarizeGroup(durations[i],rows)).filter(g=>g.count),
    sessions:timing.map((rows,i)=>summarizeGroup(sessions[i],rows)).filter(g=>g.count),
  };
}

export function monthlyActivity(entries:Entry[],points:Valuation[],year:string,activity:ReturnType<typeof tradingBehavior>['activity']){
  const months=new Map(periods(points,'month',entries).filter(p=>p.key.startsWith(year)).map(p=>[p.key,p]));
  const keys=[...new Set([...activity.keys(),...months.keys()])].sort().reverse();
  return keys.map(key=>{
    const {buys,sells,profit}=activity.get(key)??{buys:0,sells:0,profit:0};
    const row=months.get(key);
    return {key,buys,sells,profit,pnl:row?.complete?row.pnl:null};
  });
}

type Result={key:string;pnl:number|null};
function extremes(rows:Result[]){
  let high:Result|null=null,low:Result|null=null;
  for(const row of rows){
    if(row.pnl===null)continue;
    if(!high||row.pnl>high.pnl!)high=row;
    if(!low||row.pnl<low.pnl!)low=row;
  }
  return {high,low};
}

export function reportHighlights(entries:Entry[],points:Valuation[],report:NonNullable<ReturnType<typeof investmentReport>>,key:string){
  // Use the same opening conditions as the calendar, including the prior
  // month/year. A missing close invalidates both adjoining daily intervals.
  const annual=key.length===4;
  const selected=(unit:'day'|'month')=>periods(points,unit,entries)
    .filter(p=>p.key.startsWith(key)).map(p=>({key:p.key,pnl:p.complete?p.pnl:null}));
  const days=selected('day');
  const cells=annual?selected('month'):days;
  const assets=points.filter(p=>p.day.startsWith(key)).map(p=>({day:p.day,n:p.totalAssets,gapReason:p.gapReason}));
  return {
    assets,cells,maximum:Math.max(.01,...cells.map(c=>Math.abs(c.pnl??0))),
    days:extremes(days.filter(p=>isTradingDay(p.key))),
    stocks:extremes(report.rows.map(r=>({key:r.symbol,pnl:r.pnl}))),
  };
}
