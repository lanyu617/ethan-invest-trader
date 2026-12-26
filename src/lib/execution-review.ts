import { earlyClose, marketTime, newYorkDay } from '../ai/market-clock.mjs';
import { isTradingDay, nextDay } from '../ai/market-session';
import { receiptText, type OrderFeed } from '../ai/broker-orders';
import type { DayPlan } from '../ai/day-plan';
import type { Mark, Market } from '../portfolio';

type Check={state:'filled'|'partial'|'unfilled'|'open'|'unknown'|'unmatched'|'ambiguous';label:string;qty?:number;average?:number};
type Ticket={side:'buy'|'sell';price:number;shares:number;check?:Check};
export type SavedPlan={day:string;id:string;asOf:string;expiresAt:string;ai:boolean;tickets:Ticket[];checkedAt?:number};
export type ExecutionStats=Record<string,{day:string;executed:number;planned:number;checked:number;slippage:number}>;
const priceMatch=(a:{side:string;price:number},b:{side:string;price:number})=>a.side===b.side&&Math.abs(a.price-b.price)<1e-6;
const inWindow=(p:SavedPlan,t:number)=>Date.parse(p.asOf)<=t&&t<=Date.parse(p.expiresAt);
const ambiguous:Check={state:'ambiguous',label:'匹配不唯一'};
const unknown:Check={state:'unknown',label:'待核对'};

function resolve(plan:SavedPlan,order:Ticket,feed:OrderFeed,plans:SavedPlan[]):Check{
  const matches=feed.items.filter(r=>priceMatch(r,order));
  if(!matches.length)return {state:'unmatched',label:'未匹配到委托'};
  const r=matches[0];
  if(matches.length!==1||!r.eligible||r.shares!==order.shares||r.at>feed.at||!inWindow(plan,r.at))return ambiguous;
  // A single receipt cannot be credited to multiple plan revisions.
  if(plans.some(other=>other.id!==plan.id&&other.day===plan.day&&inWindow(other,r.at)&&
      other.tickets.some(t=>priceMatch(t,r)&&t.shares===r.shares)))return ambiguous;
  const label=receiptText(r);
  if(label==='待核对'||r.filled===null||r.status==='REPLACED')return unknown;
  if(r.filled>0){
    if(!(r.fillPrice && Number.isFinite(r.fillPrice)))return {state:'unknown',label:'缺成交明细'};
    return {state:r.filled===r.shares?'filled':'partial',label,qty:r.filled,average:r.fillPrice};
  }
  if(['CANCELED','CANCELLED','REJECTED','EXPIRED'].includes(r.status))return {state:'unfilled',label};
  return {state:'open',label};
}

// Stored locally per login and per opaque account reference. Never persist an
// order ID, account number, broker payload, or model response in the archive.
export function updateArchive(rows:SavedPlan[],latest:DayPlan|undefined,account:string,feeds:OrderFeed[]){
  const plans=rows.slice();
  if(latest?.accountRef===account&&latest.orders.length&&!latest.blocked&&
      !plans.some(p=>p.id===latest.id)&&isTradingDay(latest.day)&&Number.isFinite(Date.parse(latest.asOf))){
    plans.push({id:latest.id,day:latest.day,asOf:latest.asOf,expiresAt:latest.expiresAt,ai:!!latest.verdict,
      tickets:latest.orders.map(({side,price,shares})=>({side,price,shares}))});
    plans.sort((a,b)=>Date.parse(b.asOf)-Date.parse(a.asOf));
  }
  const byDay=new Map(feeds.map(f=>[f.day,f]));
  return plans.slice(0,500).map(p=>{
    const f=byDay.get(p.day);
    if(!f || f.at<Date.parse(p.asOf) || f.at<(p.checkedAt??0))return p;
    return {...p,checkedAt:f.at,tickets:p.tickets.map(t=>({...t,check:f.complete?resolve(p,t,f,plans):unknown}))};
  });
}

export function statsForPlans(plans:SavedPlan[]):ExecutionStats {
  return Object.fromEntries(plans.map(p=>{
    let executed=0,slippage=0,checked=0;
    for(const t of p.tickets){
      const c=t.check;
      if(c?.state==='unfilled')checked++;
      if(c?.average&&c.qty){
        checked++;executed++;
        slippage+=(c.average-t.price)*c.qty*(t.side==='buy'?1:-1);
      }
    }
    return [p.id,{day:p.day,planned:p.tickets.length,executed,checked,slippage}];
  }));
}
export function closeMap(marks:Mark[]){
  const map=new Map<string,number>();
  for(const m of marks){
    const time=Date.parse(m.at);
    if(!Number.isFinite(time)||!(m.price>0))continue;
    const day=newYorkDay(time);
    if(time===Date.parse(marketTime(day,earlyClose(day)?13:16)))map.set(day,m.price);
  }
  return map;
}
// Use the actual nth exchange session. A missing bar must not shift the horizon.
export function followThrough(day:string,price:number,closes:Map<string,number>,splits:Market['splits']=[]){
  const values:(number|null)[]=[];
  if(!isTradingDay(day)||!(price>0))return [null,null,null];
  const start=day;
  for(let i=1;i<=10;){
    day=nextDay(day);
    if(!isTradingDay(day))continue;
    if(i===1||i===5||i===10){
      const close=closes.get(day);
      const ratio=splits.reduce((factor,s)=>{
        const splitDay=newYorkDay(Date.parse(s.at));
        return start<splitDay && splitDay<=day?factor*s.ratio:factor;
      },1);
      values.push(close===undefined||!(ratio>0)?null:100*(close*ratio/price-1));
    }
    i++;
  }
  return values;
}

export function missedOrders(rows:SavedPlan[],includeUnmatched=false,now=Date.now()){
  return rows.flatMap(p=>p.tickets.flatMap(t=>{
    const confirmed=t.check?.state==='unfilled';
    const noReceipt=!t.check || t.check.state==='unmatched';
    if(!confirmed && !(includeUnmatched && noReceipt && Date.parse(p.expiresAt)<now))return [];
    return [{day:p.day,t,confirmed}];
  }));
}
