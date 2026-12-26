import type { DayPlan } from './day-plan';
import type { DayOrder } from './day-orders';
import { newYorkDay } from './market-clock.mjs';

export type Receipt = {
  at:number; status:string; side:'buy'|'sell'; price:number; shares:number; filled:number|null;
  eligible:boolean; fillPrice?:number;
};
export type OrderFeed={day:string; items:Receipt[]; complete:boolean; at:number};
// Reduce the existing 180-day snapshot to the same redacted TQQQ receipts
// used by today's view. A truncated/corrupt list cannot prove uniqueness.
export function receiptHistory(rows:Record<string,unknown>[],at:number):OrderFeed[]{
  const groups=new Map<string,Record<string,unknown>[]>();
  let complete=rows.length<5000;
  for(const row of rows){
    const stamp=Date.parse(String(row.enteredTime));
    if(!Number.isFinite(stamp)||stamp>at){complete=false;continue;}
    const day=newYorkDay(stamp);
    const group=groups.get(day)??[];
    group.push(row);
    groups.set(day,group);
  }
  return [...groups.values()].map(group=>{
    const feed=dayReceipts(group,Date.parse(String(group[0].enteredTime)));
    return {...feed,at,complete:complete&&feed.complete};
  }).filter(f=>f.items.length).sort((a,b)=>b.day.localeCompare(a.day));
}
type Raw=Record<string,unknown>;
const active=new Set(['WORKING','QUEUED','ACCEPTED','PENDING_ACTIVATION','AWAITING_CONDITION','PARTIALLY_FILLED']);

// Never infer an execution from a limit, stop, or quote. Reject incomplete
// activity lists and corrections rather than presenting a partial average.
function averageFill(activities:unknown,filled:number|null) {
  if (!filled || !Array.isArray(activities)) return;
  let shares=0, amount=0;
  for(const activity of activities){
    if(activity?.activityType!=='EXECUTION')continue;
    if(activity.executionType!=='FILL' || !Array.isArray(activity.executionLegs))return;
    for(const leg of activity.executionLegs){
      if(!Number.isSafeInteger(leg?.quantity)||leg.quantity<=0||!Number.isFinite(leg.price)||leg.price<=0)return;
      shares+=leg.quantity;
      amount+=leg.price*leg.quantity;
    }
  }
  if(shares===filled && Number.isFinite(amount))return amount/shares;
}

export function dayReceipts(rows:Raw[],at:number):OrderFeed {
  const day=newYorkDay(at), items:Receipt[]=[];
  const seen=new Set<string>();
  let complete=rows.length<5000;
  for(const row of rows) {
    const entered=Date.parse(String(row.enteredTime));
    if(!Number.isFinite(entered)) { complete=false; continue; }
    if(newYorkDay(entered)!==day) continue;
    const legs=row.orderLegCollection;
    if(!Array.isArray(legs)||legs.length!==1||legs[0]?.instrument?.symbol!=='TQQQ') continue;
    const leg=legs[0],buy=leg.instruction==='BUY';
    if(!buy && leg.instruction!=='SELL') continue;
    const price=buy?row.price:row.stopPrice;
    if(typeof price!=='number'||!(price>0)||!Number.isFinite(price)||!Number.isSafeInteger(leg.quantity)||leg.quantity<=0) continue;
    const id=typeof row.orderId==='string' || Number.isSafeInteger(row.orderId)?String(row.orderId):'';
    if(id && seen.has(id)) {complete=false;continue;}
    if(id) seen.add(id);
    const n=row.filledQuantity;
    const filled=typeof n==='number' && Number.isInteger(n) && n>=0 && n<=leg.quantity?n:null;
    const fillPrice=averageFill(row.orderActivityCollection,filled);
    items.push({at:entered,side:buy?'buy':'sell',price,shares:leg.quantity,status:String(row.status),
      filled,...(fillPrice ? {fillPrice} : {}),
      eligible:!!id && row.duration==='DAY' && row.session==='NORMAL' && row.orderStrategyType==='SINGLE' &&
        (!row.childOrderStrategies || (Array.isArray(row.childOrderStrategies) && !row.childOrderStrategies.length)) && row.orderType===(buy?'LIMIT':'STOP') &&
        (row.quantity===undefined || row.quantity===leg.quantity) && (leg.instrument.assetType==='EQUITY' ||
          (leg.instrument.assetType==='COLLECTIVE_INVESTMENT' && leg.instrument.type==='EXCHANGE_TRADED_FUND'))});
  }
  return {day,at,complete,items:items.sort((a,b)=>b.at-a.at)};
}

export function receiptText(r:Receipt) {
  const n=r.filled, progress=n?' '+n+'/'+r.shares:'';
  if(n===null) return '待核对';
  if(r.status==='FILLED') return n===r.shares?'已成交'+progress:'待核对';
  if(['CANCELED','CANCELLED'].includes(r.status)) return n?'部分成交后撤单'+progress:'已撤单';
  if(r.status==='REPLACED') return '已改单'+progress;
  if(r.status==='REJECTED') return '已拒绝'+progress;
  if(r.status==='EXPIRED') return '已过期'+progress;
  if(r.status==='PENDING_CANCEL') return '撤单中'+progress;
  if(!active.has(r.status)||n===r.shares) return '待核对';
  return n?'部分成交'+progress:'已挂单';
}

// Orders entered manually at Schwab have no app ticket ID. Attribute only an
// unambiguous same-day match and never infer a fill from a quote or a missing order.
export function matchReceipt(plan:DayPlan,order:DayOrder,feed?:OrderFeed,now=Date.now()) {
  if(!feed || feed.day!==plan.day || !feed.complete || now-feed.at>720000 || feed.at>now+60000)
    return {text:'待同步',hold:true};
  const candidates=feed.items.filter(r=>r.side===order.side && Math.abs(r.price-order.price)<1e-6);
  if(!candidates.length) return {text:feed.at<Date.parse(plan.asOf)?'待同步':'未匹配',hold:false};
  const r=candidates[0];
  if(candidates.length!==1 || !r.eligible || r.shares!==order.shares || !(r.at>=Date.parse(plan.asOf)) ||
      r.at>Date.parse(plan.expiresAt) || r.at>feed.at) return {text:'同价待核对',hold:true};
  const text=receiptText(r);
  return {text,hold:true,...(r.fillPrice && r.filled && text!=='待核对' ? {execution:{price:r.fillPrice,shares:r.filled}} : {})};
}

export function heldIds(plan:DayPlan,feed:OrderFeed|undefined,now:number) {
  return plan.orders.filter(o=>matchReceipt(plan,o,feed,now).hold).map(o=>o.id);
}
