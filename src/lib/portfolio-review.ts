import { earlyClose, marketTime, newYorkDay } from '../ai/market-clock.mjs';
import { accounts, type PaperPoint } from '../ai/performance-types';
import { beijingDay, periodKey, periods, type Entry, type Sale, type history } from '../portfolio';

type Point = ReturnType<typeof history>[number];
const dayMs=86400000;
export const afterDays=(day:string,n:number)=>new Date(Date.parse(day)+n*dayMs).toISOString().slice(0,10);

export function tradeStats(sales:Sale[]) {
  let wins=0, losses=0, gains=0, lost=0, days=0, streak=0, worst=0;
  for (const {profit,daysHeld} of sales) {
    days+=daysHeld;
    if(profit>=.005){wins++;gains+=profit;}
    if(profit<=-.005){losses++;lost-=profit;streak++;worst=Math.max(worst,streak);}
    else streak=0;
  }
  return {
    wins, losses, count:sales.length, worst,
    winRate:sales.length?wins/sales.length*100:null,
    payoff:wins&&losses?(gains/wins)/(lost/losses):null,
    avgDays:sales.length?days/sales.length:null,
  };
}

export function reviewPeriod(entries:Entry[], sales:Sale[], start:string, end:string) {
  const rows=entries.filter(e=>{
    const day=beijingDay(e.at);
    return day>=start && day<=end;
  });
  const ids=new Set(rows.map(row=>row.id));
  const sold=sales.filter(s=>ids.has(s.entry.id));
  return {
    rows, sold, stats:tradeStats(sold),
    buys:rows.filter(e=>e.kind==='buy').length,
    fees:rows.reduce((sum,e)=>sum+e.fee,0),
    realized:sold.reduce((sum,s)=>sum+s.profit,0),
    income:rows.reduce((sum,e)=>sum+(e.kind==='income'||e.kind==='dividend'?e.price-e.fee:0),0),
  };
}

// Always reconstruct from source transactions, so corrected cash flows or
// backdated fills update the weekly report without any external service.
export function weeklyReport(entries:Entry[], sales:Sale[], points:Point[], day:string) {
  const key=periodKey(day,'week'), start=key.slice(0,10), end=afterDays(start,6);
  const flow=reviewPeriod(entries,sales,start,end);
  const period=periods(points,'week',entries).find(p=>p.key===key);
  const pnl=period?.complete?period.pnl:null;
  return { ...flow,start,end,pnl,change:pnl===null?null:pnl-flow.realized-flow.income };
}

export function allocation(point:Pick<Point,'marketValue'|'totalAssets'>){
  return point.totalAssets!==null && point.totalAssets>0 && point.marketValue!==null
    ? 100*point.marketValue/point.totalAssets:null;
}

// For risk only, neutralize funding changes. Treat new capital as available
// at the start of an interval and withdrawals as occurring at the end. Start
// a new segment after an unknown NAV or after capital is exhausted.
function adjustedIndex(points:Point[],rebase=false) {
  const index:{day:string; equity:number}[]=[];
  let previous:Point|undefined;
  for (const p of points) {
    if(p.totalAssets===null || p.total===null){
      index.length=0;
      previous=undefined;
      continue;
    }
    const base=(previous?.totalAssets??0)+p.deposits-(previous?.deposits??0);
    let equity=1;
    if(previous && previous.totalAssets!==null && previous.totalAssets>0 && base>0){
      equity=index.at(-1)!.equity*(1+(p.total-previous.total!)/base);
    } else {
      index.length=0;
      if(!rebase && p===points[0] && base>0)equity+=p.total/base;
    }
    index.push({day:p.day,equity});
    previous=p;
  }
  return index;
}

function drawdown(rows:{day:string;equity:number}[], initial=rows[0]?.equity) {
  if(!rows.length || !(initial>0))return null;
  let high=initial, highDay=rows[0].day, worst=0, current=0;
  let peak='', trough='', recovered='';
  for(const row of rows){
    if(row.equity>=high-1e-10){
      if(peak && !recovered)recovered=row.day;
      high=Math.max(high,row.equity);
      highDay=row.day;
      current=0;
    }else{
      current=(row.equity/high-1)*100;
      if(current<worst){
        peak=highDay;
        trough=row.day;
        worst=current;
        recovered='';
      }
    }
  }
  return {worst,current,peak,trough,recovered,
    days:recovered?Math.round((Date.parse(recovered)-Date.parse(peak))/dayMs):null};
}

export function portfolioRisk(points:Point[]) {
  const index=adjustedIndex(points);
  const continuous=index.length===points.length;
  return {from:index[0]?.day, continuous,
    risk: index.length<2?null:drawdown(index,continuous?1:undefined),
    usage:points.map(p=>({day:p.day,n:allocation(p)}))};
}

// Merge only genuine US closes. Beijing calendar dates shift overnight;
// neither a live intraday quote nor a stale previous close is a comparator.
export function commonRisk(points:Point[],simulated:PaperPoint[]) {
  const byDay=new Map(simulated.filter(p=>p.closed&&!p.incomplete).map(p=>[p.day,p]));
  const real:Point[]=[], paper:PaperPoint[]=[];
  for(const p of points){
    const at=Date.parse(p.at), day=newYorkDay(at), sample=byDay.get(day);
    if(!sample || p.totalAssets===null || p.totalAssets<=0 || p.total===null ||
        at!==Date.parse(marketTime(day,earlyClose(day)?13:16)))continue;
    real.push({...p,day});
    paper.push(sample);
  }
  if(real.length<2)return null;
  const indexed=adjustedIndex(real,true);
  return {
    start:real[0].day, end:real.at(-1)!.day, count:real.length,
    live:drawdown(indexed)?.worst??null,
    simulated:accounts.map(k=>({key:k,worst:drawdown(paper.map(p=>({day:p.day,equity:p.equity[k]})))?.worst??null})),
  };
}

type Notebook = Record<string,string>;
const prefix='ETHAN-JOURNAL/1\n';

// Older clients use a single plain note. Preserve that exact value until
// dated notes are added, and never discard an unrecognized legacy payload.
export function readNotes(raw:string):Notebook {
  if(raw.startsWith(prefix)){
    try{
      const data=JSON.parse(raw.slice(prefix.length));
      if(data && typeof data==='object' && typeof data.all==='string' &&
        Object.entries(data).every(([k,v])=>(k==='all'||/^\d{4}-\d{2}-\d{2}$/.test(k)) && typeof v==='string'))return data;
    }catch{ /* plain legacy text */ }
  }
  return {all:raw};
}

export function writeNotes(data:Notebook) {
  const notes=Object.entries(data).filter(([k,v])=>k!=='all'&&v!=='');
  return !notes.length && !data.all.startsWith(prefix)?data.all:prefix+JSON.stringify({all:data.all,...Object.fromEntries(notes)});
}
