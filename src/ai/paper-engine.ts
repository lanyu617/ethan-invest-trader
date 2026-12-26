import { closedDays, signal, startLab, step, type LabBook, type LabSignal } from './strategy-lab';
import { book, type Entry, type Market } from '../portfolio';
import type { PaperBar } from '../server/paper-bars';
import { dayOrders, type DayOrder } from './day-orders';
import { marketTime, newYorkDay } from './market-clock.mjs';
import { isTradingDay, nextDay, settlementDay, tradingSession } from './market-session';
import { riskPlan } from './plan';
import { researchBook, researchInventory } from './research-book';
import { researchPlan } from './research-plan';
import { DEFAULT_RISK_SETTINGS } from './types';
import { accounts, type Balances, type PaperAccount, type PaperDetail, type PaperOrder, type PaperPoint, type PaperSatellite } from './performance-types';

export const INITIAL = 10000;
export const VERSION = 'TQQQ-v4.1-paper-1';
const feeRate=.001;
const risk={...DEFAULT_RISK_SETTINGS,research:true};
const minute=60000;
const startMinute=(at:string)=>Math.ceil(Date.parse(at)/minute)*minute;
const iso=(ms:number)=>new Date(ms).toISOString();
const cents=(n:number)=>Math.round(n*100)/100;
export function byAccount<T>(get:(account:PaperAccount)=>T):Balances<T>{
  return {hold:get('hold'),rules:get('rules'),ai:get('ai')};
}

type FillEntry=Entry & {exitDay?:string};
type Ledgers=Balances<FillEntry[]>;
type Ticket=PaperOrder & {allocations:DayOrder['allocations'];budget?:number};
export type Decision=NonNullable<PaperDetail['decision']>;
interface Signal {
  account:'rules'|'ai'; status:string; prior:number|null; atrRatio:number|null;
  qqqClose:number|null; sma30:number|null; available:number; reserved:number;
  reasons:string[];
}
export interface Observation {
  slot:string; at:string; price:number|null; quoteAt:string|null;
  qqq:number|null; qqqAt:string|null;
}
export interface PaperDay {
  experiment?:LabSignal;
  satellite?:PaperSatellite;
  from?:string;
  vetoFrom?:string;
  day:string; start:string; end:string; version:string;
  splits:Market['splits']; snapshots:Observation[]; tickets:Ticket[];
  signals:Signal[]; decision:Decision|null;
  bars:PaperBar[]; updated:string; official:number|null; skippedDays:number;
}
export interface PaperSeed {
  at:string; cash:number; shares:number; price:number; entries:Entry[];
  splits?:Market['splits']; pending?:number; boughtToday?:boolean;
}
type Origin={at:string;initial:number;pending:number;boughtToday:boolean};
export interface PaperState {origin?:Origin;lab?:LabBook;ledger:Ledgers;frame:PaperDay}
export interface PaperTick {
  satellite?:PaperSatellite;
  day:string; slot:string; now:number; observed:number;
  tqqq?:Market; qqq?:Market; decision:Decision|null;
}
export type StoredDay={day:string;point:PaperPoint;detail:PaperDetail & {
  signals:Signal[]; snapshots:Observation[]; skippedDays:number;
  parameters:{risk:typeof risk;feeRate:number;corePct:number}; splits:Market['splits'];
};bars:PaperBar[]};

export function newSession(day:string,previous?:string): PaperDay {
  const {start,end,day:valid}=tradingSession(Date.parse(marketTime(day,9,30)));
  if(valid!==day) throw Error('No regular session');
  let skippedDays=0;
  if(previous) for(let d=nextDay(previous);d<day;d=nextDay(d)) if(isTradingDay(d)) skippedDays++;
  return {day,start,end,version:VERSION,splits:[],snapshots:[],tickets:[],signals:[],decision:null,
    bars:[],updated:start,official:null,skippedDays};
}

// Derive the open sleeves once, using the same split and lot matching rules as
// the live preview. Persist no broker IDs, notes, cash flows or closed trades.
export function compactSeed(seed:PaperSeed):PaperSeed {
  const {at,price,cash,shares,entries}=seed;
  const now=Date.parse(at);
  const initial=cents(cash+shares*price);
  if(!Number.isFinite(now) || ![cash,shares,price,initial,seed.pending??0].every(n=>Number.isFinite(n)&&n>=0)
    || price===0 || initial===0 || !Array.isArray(entries)) throw Error('Invalid paper seed');
  const ids=new Set<string>();
  for(const e of entries) {
    if(!e.id || ids.has(e.id) || ![e.price,e.shares,e.fee,e.amount??0].every(Number.isFinite) || e.fee<0 ||
      (['buy','sell','split'].includes(e.kind) && (e.shares<=0 || e.price<=0 || (e.amount!==undefined && e.amount<=0))))
      throw Error('Invalid paper seed entry');
    ids.add(e.id);
  }
  const inventory=researchInventory(entries,{splits:seed.splits??[]},now);
  const held=inventory.lots.reduce((n,l)=>n+l.shares,0);
  if(inventory.issues.size || !Number.isFinite(held) || Math.abs(held-shares)>1e-6)
    throw Error('Paper seed lots do not reconcile');
  // Keep the original price basis for the strategy's pre-split trigger
  // rounding. The split calendar normalizes these quantities exactly once.
  const buys=inventory.lots.map((lot,i):Entry=>({
    id:'opening-'+i,kind:'buy',at:iso(Math.min(now,Date.parse(marketTime(lot.day,9,30)))),
    tradeDate:lot.day,datePrecision:'day',price:lot.price*lot.factor,shares:lot.shares/lot.factor,
    amount:lot.cost*lot.shares,fee:Math.max(0,(lot.cost-lot.price)*lot.shares),
    note:lot.sleeve?'['+lot.sleeve+'档]':'[底仓]',
  }));
  const splits=[...inventory.splits].map(([d,ratio])=>({at:marketTime(d,0),ratio}));
  return {at,price,cash,shares,entries:buys,splits,pending:Math.max(seed.pending??0,inventory.pending),
    boughtToday:seed.boughtToday===true || inventory.boughtToday};
}

export function validateSeed(seed:PaperSeed) {
  try {compactSeed(seed);return true;} catch {return false;}
}

function unsettled(origin:Origin|undefined,day:string) {
  return origin?.pending && day<settlementDay(newYorkDay(Date.parse(origin.at)))?origin.pending:0;
}

export function startPaper(day:string,seed?:PaperSeed):PaperState {
  const frame=newSession(day);
  const funding=(at:string,price:number):Entry=>({id:'funding',kind:'cash',at,shares:0,price,fee:0,note:''});
  if(!seed) return {ledger:byAccount(()=>[funding(frame.start,INITIAL)]),frame};
  const {at,cash,shares,price,entries,splits,pending=0,boughtToday=false}=compactSeed(seed);
  const initial=cents(cash+shares*price);
  frame.splits=splits??[];
  frame.from=iso(Math.max(Date.parse(frame.start),startMinute(at)));
  frame.updated=iso(Math.max(Date.parse(frame.start),Date.parse(at)));
  const ledger=byAccount(account=>{
    const buys:Entry[]=account==='hold' ? (shares?[{id:'hold',kind:'buy',at,shares,price,fee:0,note:'[底仓]'}]:[])
      : entries.map(e=>({...e}));
    const cost=buys.reduce((sum,e)=>sum+(e.amount??e.shares*e.price+e.fee),0);
    return [funding(at,cost+cash),...buys];
  });
  return {origin:{at,initial,pending,boughtToday},ledger,frame,lab:startLab(cash,shares,price)};
}

// A day is replayable from the prior close and immutable signals. Retrying a
// slot can fill data gaps but cannot rewrite a published minute or a decision.
export function mergeMinutes(frame:PaperDay,bars:PaperBar[],now:number) {
  const known=new Map(frame.bars.map(b=>[Date.parse(b.at),b]));
  const from=Date.parse(frame.from??frame.start),until=Math.min(now,Date.parse(frame.end));
  for(const b of bars){
    const t=Date.parse(b.at);
    if(!Number.isFinite(t)||t%minute!==0||t<from||t+minute>until||known.has(t)) continue;
    if(b.volume!==undefined && !(Number.isFinite(b.volume) && b.volume>0)) continue;
    if(![b.open,b.high,b.low,b.close].every(n=>Number.isFinite(n)&&n>0) ||
       b.low>Math.min(b.open,b.close)||b.high<Math.max(b.open,b.close)) continue;
    known.set(t,b);
  }
  frame.bars=[...known.values()].sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
}

function fresh(q:Market|undefined,frame:PaperDay,now:number) {
  if(!q || !Number.isFinite(q.price) || q.price<=0 || q.source==='嘉信延迟' || q.source==='嘉信旧报价') return false;
  const time=Date.parse(q.at);
  return time>=Date.parse(frame.start) && time<=Date.parse(frame.end) && time<=now && now-time<20*minute;
}
export function markClose(frame:PaperDay,market?:Market) {
  const mark=market?.marks.find(m=>Date.parse(m.at)===Date.parse(frame.end));
  if(mark && Number.isFinite(mark.price) && mark.price>0) frame.official=mark.price;
  else if(market && market.at===frame.end && Number.isFinite(market.price) && market.price>0) frame.official=market.price;
}

function plan(entries:FillEntry[],tqqq:Market,qqq:Market,now:number,origin?:Origin) {
  const quotes={TQQQ:tqqq,QQQ:qqq};
  const exits=new Map(entries.flatMap(e=>e.exitDay?[[e.id,e.exitDay] as const]:[]));
  const lots=researchBook(entries,tqqq,now,exits);
  lots.pending+=unsettled(origin,newYorkDay(now));
  if(origin?.boughtToday && newYorkDay(Date.parse(origin.at))===newYorkDay(now)) lots.boughtToday=true;
  const positions=lots.held?[{symbol:'TQQQ',shares:lots.held}]:[];
  const cash=lots.cash,assets=cash===null?null:cash+lots.held*tqqq.price;
  const base=riskPlan({cash,assets,positions,quotes,risk},now);
  return researchPlan({book:lots,base,risk,assets,cash,average:null,held:lots.held,quotes},now);
}

function prepare(state:PaperState,tqqq:Market,qqq:Market,observed:number) {
  const {frame,ledger,origin}=state;
  const placedAt=iso(observed);
  // The original experiment buys all three accounts together. Imported
  // shares are already funded, and its hold benchmark never trades.
  const plans=(['rules','ai'] as const).map(account=>({account,p:plan(ledger[account],tqqq,qqq,observed,origin)}));
  if(plans.some(({p})=>p.status==='blocked')) return;
  for(const account of accounts){
    if(origin && (account==='hold' || (origin.boughtToday && newYorkDay(Date.parse(origin.at))===frame.day))) continue;
    if(ledger[origin?account:'hold'].some(e=>e.kind==='buy')) continue;
    const initial=origin?.initial??INITIAL;
    const budget=account==='hold'?initial:Math.min(initial*.1,initial-unsettled(origin,frame.day));
    if(budget>0) frame.tickets.push({account,side:'buy',kind:account==='hold'?'market':'core',budget,
      price:null,placedAt,shares:0,status:'open',allocations:[]});
  }
  for(const {account,p} of plans){
    frame.signals.push({account,status:p.status,prior:p.prior,atrRatio:p.vol,qqqClose:p.qqqClose,sma30:p.sma30,
      available:p.available,reserved:p.reserved,reasons:p.reasons});
    for(const o of dayOrders(p)){
      // A sell stop already through its level at submission is a market exit
      // on the next observable minute. No assumed execution at the old stop.
      const kind=o.side==='buy'?'limit':o.review?'market':'stop';
      frame.tickets.push({account,side:o.side,kind,price:o.price,shares:o.shares,placedAt,
        status:'open',allocations:o.allocations});
    }
  }
}

export function observe(state:PaperState,tick:PaperTick,bars:PaperBar[]) {
  const {frame}=state;
  const {tqqq,qqq,observed,now}=tick;
  if(frame.day!==tick.day || now<observed || frame.snapshots.some(o=>o.slot===tick.slot)) return false;
  const review=!frame.decision && tick.decision && tick.slot==='10:30' && Date.parse(tick.decision.at)>=observed &&
    Date.parse(tick.decision.at)<=now && newYorkDay(Date.parse(tick.decision.at))===tick.day;
  if(observed<Date.parse(frame.updated)) {
    // The half-hour task can await AI while the minute writer advances.
    // Accept only its verdict. Never roll back the quote, signal or a fill.
    if(!review || (state.origin && observed<Date.parse(state.origin.at))) return false;
    frame.decision=tick.decision;
    frame.vetoFrom=iso(Math.floor(Date.parse(frame.updated)/minute)*minute);
    frame.updated=iso(Math.max(Date.parse(frame.updated),now));
    mergeMinutes(frame,bars,now);
    return true;
  }
  if(tick.satellite) frame.satellite=tick.satellite;
  const valid=fresh(tqqq,frame,observed), index=fresh(qqq,frame,observed);
  if(tqqq) {
    const splits=new Map(frame.splits.map(s=>[newYorkDay(Date.parse(s.at)),s]));
    for(const s of tqqq.splits) {
      if(state.origin && Date.parse(s.at)<=Date.parse(state.origin.at)) continue;
      if((!s.symbol || s.symbol==='TQQQ') && Date.parse(s.at)<=observed && Number.isFinite(s.ratio) && s.ratio>0)
        splits.set(newYorkDay(Date.parse(s.at)),s);
    }
    frame.splits=[...splits.values()];
  }
  if(!frame.signals.length && tqqq && qqq && valid && index && observed<Date.parse(frame.end)) {
    prepare(state,{...tqqq,splits:frame.splits},qqq,observed);
  }
  if(!frame.experiment && valid && tqqq?.dailySource==='Schwab' && tqqq.bars?.length &&
      Math.ceil(observed/minute)*minute<Date.parse(frame.end)) {
    const history=closedDays(tqqq.bars,Date.parse(frame.start)-1);
    const target=signal(history,frame.day,state.lab);
    if(target) frame.experiment={...target,at:iso(Math.ceil(observed/minute)*minute)};
  }
  // The completed candles retain the intraday path. Keep the regular audit
  // snapshots and only the latest minute (plus last good quote on a gap).
  if(tick.slot.startsWith('m-')){
    const lastGood=valid?undefined:frame.snapshots.findLast(s=>s.price!==null);
    frame.snapshots=frame.snapshots.filter(s=>!s.slot.startsWith('m-') || s===lastGood);
  }
  frame.snapshots.push({slot:tick.slot,at:iso(observed),price:valid?tqqq!.price:null,quoteAt:valid?tqqq!.at:null,
    qqq:index?qqq!.price:null,qqqAt:index?qqq!.at:null});
  if(review) frame.decision=tick.decision;
  frame.updated=iso(now);
  mergeMinutes(frame,bars,now);
  if(now>=Date.parse(frame.end)) markClose(frame,tqqq);
  return true;
}

function match(ticket:Ticket,frame:PaperDay,cancelAt:number,closed:boolean,missing:boolean):Ticket {
  const order={...ticket};
  const start=startMinute(ticket.placedAt);
  const canceled=order.account==='ai' && order.kind==='limit' && Number.isFinite(cancelAt);
  const trigger=order.kind==='limit'||order.kind==='stop'?order.price:null;
  const bar=frame.bars.find(b=>{
    const time=Date.parse(b.at);
    return time>=start && (!canceled || time<cancelAt) && (trigger===null || b.low<=trigger);
  });
  if(!bar) {
    if(canceled) {
      // The minute in progress when the model returned might still fill.
      // Wait for every eligible pre-cancellation candle before confirming.
      const seen=frame.bars.filter(b=>Date.parse(b.at)>=start && Date.parse(b.at)<cancelAt).length;
      order.status=seen*minute<cancelAt-start?'unknown':'canceled';
    } else order.status=closed?(missing?'unknown':'expired'):'open';
    return order;
  }
  const price=trigger===null?bar.open:Math.min(bar.open,trigger);
  if(order.budget!==undefined){
    order.shares=Math.floor(order.budget/(price*(1+feeRate)));
    if(!order.shares){ order.status='expired';return order; }
    order.allocations=[{shares:order.shares,sleeve:0}];
  }
  order.fill={at:bar.at,price,fee:price*order.shares*feeRate};
  order.status='filled';
  return order;
}

function entriesFor(orders:Ticket[],account:PaperAccount) {
  const entries:FillEntry[]=[];
  orders.forEach((order,i)=>{
    const {fill}=order;
    if(order.account!==account||!fill) return;
    if(order.allocations.reduce((n,a)=>n+a.shares,0)!==order.shares) throw Error('Invalid paper allocation');
    order.allocations.forEach(({day,sleeve,shares},j)=>{
      entries.push({id:fill.at+'-'+i+'-'+j,kind:order.side,at:fill.at,
        price:fill.price,shares,fee:fill.fee*shares/order.shares,note:sleeve?'['+sleeve+'档]':'[底仓]',
        ...(day?{exitDay:day}:{})});
    });
  });
  return entries.sort((a,b)=>a.at.localeCompare(b.at)||a.id.localeCompare(b.id));
}

export function settle(state:PaperState):{ledger:Ledgers;row:StoredDay}|null {
  const {frame}=state;
  const {day,bars,signals,snapshots,updated,version,skippedDays}=frame;
  const start=Date.parse(frame.from??frame.start),end=Date.parse(frame.end),now=Date.parse(updated);
  const closed=now>=end;
  const latest=snapshots.filter(s=>s.price!==null).at(-1);
  const lastBar=bars.at(-1);
  const mark=closed?frame.official:null;
  const price=mark??(lastBar && Date.parse(lastBar.at)+minute>=Date.parse(latest?.quoteAt??frame.start)
    ?lastBar.close:latest?.price);
  if(!price || !Number.isFinite(price)) return null;
  const expected=Math.floor((Math.min(end,now)-start)/minute);
  const missing=Math.max(0,expected-bars.length);
  const stalePositions=frame.satellite?.positions.some(p=>!Number.isFinite(Date.parse(p.at)) ||
    Math.abs(Math.min(end,now)-Date.parse(p.at))>120000);
  const incomplete=!!missing || !signals.length || !!skippedDays || (closed && !mark) || !!stalePositions;
  const decision=frame.decision?{...frame.decision}:null;
  const reviewed=!!decision && ['consider','avoid','observe'].includes(decision.verdict);
  const defer=reviewed && decision!.applied && decision!.verdict!=='consider';
  // A decision partway through a candle takes effect on the next full
  // minute. Earlier fills can never be canceled retroactively.
  const cancelAt=defer?Math.max(startMinute(decision!.at),startMinute(frame.vetoFrom??frame.start)):Infinity;
  const orders=frame.tickets.map(o=>match(o,frame,cancelAt,closed,!!missing));
  const canceled=orders.filter(o=>o.status==='canceled');
  if(decision) decision.canceled=canceled.length;
  const ledger=byAccount(a=>[...state.ledger[a],...entriesFor(orders,a)]);
  const market:Market={price,at:updated,source:'simulation',marks:[],splits:frame.splits};
  const balances=byAccount(a=>book(ledger[a],market));
  const cash=byAccount(a=>cents(balances[a].cash!));
  const shares=byAccount(a=>balances[a].shares);
  if(accounts.some(a=>!Number.isFinite(cash[a])||cash[a]<0||shares[a]<0)) throw Error('Unfunded simulation');
  const equity=byAccount(a=>cents(balances[a].cash!+shares[a]*price));
  const utilization=byAccount(a=>equity[a]>0?shares[a]*price/equity[a]*100:0);
  const trades=byAccount(a=>orders.filter(o=>o.account===a&&o.fill).length);
  // Isolate the day's skipped fills using C's own morning holdings.
  // B's capital will usually have diverged after earlier decisions.
  let impact:number|null=null;
  if(closed && !incomplete && canceled.length) {
    impact=cents(canceled.reduce((n,ticket)=>{
      const {fill}=match(ticket,frame,Infinity,true,false);
      const delta=fill?(fill.price-price)*ticket.shares+fill.fee:0;
      ticket.ifKept=fill?{...fill,impact:cents(delta)}:null;
      return n+delta;
    },0));
  }
  const notes:string[]=[];
  if(skippedDays) notes.push('此前缺少 '+skippedDays+' 个交易日');
  if(stalePositions) notes.push('其他持仓报价过期');
  if(missing) notes.push('缺 '+missing+' 根分钟线');
  if(closed && !mark) notes.push('等待确认收盘价');
  if(!signals.length) notes.push('等待有效信号');
  else if(signals[0].status==='paused') notes.push('QQQ 暂停新增');
  if(closed && !decision) notes.push('未取得定时复核');
  // Keep light-weight comparison inputs once the latest 30 details roll off.
  const fees=byAccount(a=>orders.reduce((n,o)=>n+(o.account===a && o.fill?o.fill.fee:0),0));
  const point:PaperPoint={day,price,equity,closed,incomplete,impact,reviewed,deferred:canceled.length>0,
    utilization,trades,fees,version,...(reviewed && decision?.model ? {reviewModel:decision.model}:{})};
  if(state.origin) point.initial=state.origin.initial;
  if(frame.satellite) point.satellite=frame.satellite;
  if(decision?.costMicros!=null) point.reviewCostMicros=decision.costMicros;
  point.splitRatio=frame.splits.filter(s=>newYorkDay(Date.parse(s.at))===day &&
    (!state.origin || Date.parse(s.at)>Date.parse(state.origin.at))).reduce((n,s)=>n*s.ratio,1);
  if(impact!==null) point.canceledFills=canceled.reduce((v,o)=>o.ifKept?{
    shares:v.shares+o.shares,basis:v.basis+o.ifKept.price*o.shares+o.ifKept.fee,count:v.count+1
  }:v,{shares:0,basis:0,count:0});
  const order=frame.experiment;
  if(order || state.lab) {
    const fill=order?bars.find(b=>b.at===order.at || Date.parse(b.at)===Date.parse(order.at))?.open??null:null;
    const ratio=point.splitRatio;
    const gap=!!skippedDays || !!stalePositions || !order || (!fill && (closed || now>=Date.parse(order.at)+minute)) || (closed && !mark);
    point.lab=step(day,state.lab,order??null,fill,price,closed,gap,ratio,unsettled(state.origin,day));
    if(state.origin) point.lab.initial=state.origin.initial;
  }
  const detail={day,asOf:updated,version,price,closed,incomplete,note:notes.join(' · '),decision,
    ...(frame.satellite?{satellite:frame.satellite}:{}),
    impact,orders,cash,shares,equity,signals,snapshots,skippedDays,parameters:{risk,feeRate,corePct:10},splits:frame.splits};
  return {ledger,row:{day,point,detail,bars}};
}
