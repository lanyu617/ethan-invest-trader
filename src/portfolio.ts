import { earlyClose, marketTime, newYorkDay } from './ai/market-clock.mjs';
import { isTradingDay, nextDay } from './ai/market-session';

export interface Entry {id:string;kind:'buy'|'sell'|'dividend'|'split'|'cash'|'cash-out'|'income';at:string;price:number;shares:number;fee:number;note:string;symbol?:string;amount?:number;tradeDate?:string;datePrecision?:'day'}
export const isCash = (kind: Entry['kind']) => kind === 'cash' || kind === 'cash-out';
export const symbolOf = (entry: Entry) => entry.symbol ?? 'TQQQ';
export const validSymbol = (symbol: unknown): symbol is string => typeof symbol==='string'&&/^[A-Z][A-Z0-9.-]{0,9}$/.test(symbol);
export interface Mark {at:string;price:number;symbol?:string}
export interface Bar {at:string;open:number;high:number;low:number;close:number;volume:number}
export interface Market {intraday?:import('./ai/intraday').Intraday;spreadBps?:number|null;dailySource?:'Schwab';price:number;at:string;source:string;marks:Mark[];splits:{at:string;ratio:number;symbol?:string}[];assets?:Record<string,Market>;bars?:Bar[];session?:{start:string;end:string};fetchedAt?:string}
export const beijingDay=(at:string)=>new Date(Date.parse(at)+28800000).toISOString().slice(0,10);
// Preserve the date of date-only broker records. Timed fills and price bars
// must share the exchange's calendar, including the switch to daylight time.
export const tradeDay=(entry:Entry)=>entry.tradeDate??newYorkDay(Date.parse(entry.at));
const closeAt=(day:string)=>marketTime(day,earlyClose(day)?13:16);
// Legacy date-only imports used 16:00 even on short sessions. Keep the
// original ledger intact and share its corrected valuation times across ticks.
const normalizedLedgers=new WeakMap<Entry[],Entry[]>();
export function valuationLedger(entries:Entry[]){
 const existing=normalizedLedgers.get(entries);
 if(existing)return existing;
 const ledger=entries.some(e=>e.tradeDate) ? entries.map(e=>{
  if(!e.tradeDate || isCash(e.kind))return e;
  const close=closeAt(e.tradeDate);
  return Date.parse(e.at)>Date.parse(close) || newYorkDay(Date.parse(e.at))!==e.tradeDate
    ? {...e,at:close}:e;
 }):entries;
 normalizedLedgers.set(entries,ledger);
 return ledger;
}
export function validateEntries(input:unknown):Entry[]{
 if(!Array.isArray(input)||input.length>10000)throw Error('成交记录最多 10,000 条。');
 const ids=new Set<string>();
 for(const t of input){
  if(!t||typeof t.id!=='string'||!t.id||ids.has(t.id)||!['buy','sell','dividend','split','cash','cash-out'].includes(t.kind)||typeof t.at!=='string'||!/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(t.at)||!Number.isFinite(Date.parse(t.at))||Date.parse(t.at)>Date.now()+60000||Date.parse(t.at)<Date.parse('2010-02-09T00:00:00Z')||typeof t.note!=='string'||t.note.length>1000)throw Error('记录格式或时间无效（需为 TQQQ 成立后的带时区时间）。');
  for(const k of ['price','shares','fee'])if(!Number.isFinite(t[k])||t[k]<0||t[k]>1e9)throw Error('价格、数量和费用需为有效非负数字。');
  if(t.price<=0||(!isCash(t.kind)&&t.kind!=='dividend'&&t.shares<=0))throw Error('请填写大于零的价格与数量。');
  if(isCash(t.kind)&&(t.shares!==0||t.fee!==0))throw Error('现金记录只填写实际存入或取出的金额。');
  if(t.symbol!==undefined&&!validSymbol(t.symbol))throw Error('证券代码无效。');
  if(t.amount!==undefined&&(!['buy','sell'].includes(t.kind)||!Number.isFinite(t.amount)||t.amount<=0||Math.abs(t.amount-(t.shares*t.price+(t.kind==='buy'?t.fee:-t.fee)))>0.011))throw Error('实际成交金额与价格、数量不一致。');
  if(t.tradeDate!==undefined&&(!/^\d{4}-\d{2}-\d{2}$/.test(t.tradeDate)||!Number.isFinite(Date.parse(t.tradeDate))||t.datePrecision!=='day'))throw Error('交易日期无效。');
  if(t.datePrecision!==undefined&&!t.tradeDate)throw Error('缺少交易日期。');
  ids.add(t.id);
 }
 return input.map(t=>({id:t.id,kind:t.kind,at:t.at,price:t.price,shares:t.shares,fee:t.fee,note:t.note,...(t.symbol?{symbol:t.symbol}:{}),...(t.amount===undefined?{}:{amount:t.amount}),...(t.tradeDate?{tradeDate:t.tradeDate,datePrecision:t.datePrecision}:{})})).sort((a,b)=>Date.parse(a.at)-Date.parse(b.at)||a.id.localeCompare(b.id));
}
export function bookEvents(entries:Entry[],market?:Market|null):Entry[]{
 const first=entries.length?Math.min(...entries.map(t=>Date.parse(t.at))):Infinity;
 const events=[...entries,...(market?.splits??[]).filter(s=>Date.parse(s.at)>first&&!entries.some(t=>t.kind==='split'&&tradeDay(t)===newYorkDay(Date.parse(s.at)))).map(s=>({id:'split-'+s.at,kind:'split' as const,at:s.at,price:s.ratio,shares:1,fee:0,note:''}))].sort((a,b)=>Date.parse(a.at)-Date.parse(b.at)||a.id.localeCompare(b.id));
 return events;
}
export type Sale = {entry:Entry; profit:number; cost:number; daysHeld:number};
// Each cursor is private to a single, chronologically ordered replay. Advance a
// holding once for all its valuation dates, using the same rules as a single NAV.
function bookCursor(entries:Entry[],market?:Market|null,sales?:Sale[]){
 const events=bookEvents(entries,market);
 let index=0,acquired=0,lastTrade=-Infinity;
 let shares=0,cost=0,realized=0,bought=0,fees=0,dividends=0,sold=0,deposits=0,withdrawals=0,cashRecorded=false;
 function advance(until:number){
 for(;index<events.length;index++){const t=events[index],at=Date.parse(t.at);if(at>until)break;
  if(t.kind==='buy'||t.kind==='sell'||t.kind==='split')lastTrade=at;
  if(t.kind==='buy'){
   acquired=(acquired*shares+at*t.shares)/(shares+t.shares);
   const payment=t.amount??(t.shares*t.price+t.fee);cost+=payment;bought+=payment;shares+=t.shares;fees+=t.fee;
  }
  else if(t.kind==='sell'){
   if(t.shares>shares+1e-7)throw Error('卖出数量超过当时持仓，请补录较早的买入或核对拆股。');
   const removed=shares?cost*t.shares/shares:0;
   const proceeds=t.amount??(t.shares*t.price-t.fee);
   sales?.push({entry:t,profit:proceeds-removed,cost:removed,daysHeld:Math.max(0,at-acquired)/86400000});
   realized+=proceeds-removed;sold+=proceeds;cost-=removed;shares-=t.shares;fees+=t.fee;
   if(Math.abs(shares)<1e-7){shares=0;cost=0;}
  }
  else if(t.kind==='income')dividends+=t.price;
  else if(t.kind==='dividend'){dividends+=t.price-t.fee;fees+=t.fee;}
  else if(t.kind==='cash'){deposits+=t.price;cashRecorded=true;}
  else if(t.kind==='cash-out'){withdrawals+=t.price;cashRecorded=true;}
  else if(t.kind==='split')shares*=t.price/t.shares;
 }
 // Older ledgers have no funding records: do not invent an opening balance.
 const cash=cashRecorded||(!bought&&!sold&&!dividends)?deposits-withdrawals-bought+sold+dividends:null;
 return {shares,cost,average:shares?cost/shares:null,realized,bought,fees,dividends,sold,cash,deposits,withdrawals};
 }
 return {advance,get lastTrade(){return lastTrade;},get funded(){return cashRecorded;}};
}
function singleValue(b:ReturnType<ReturnType<typeof bookCursor>['advance']>,mark:Mark|null,until:number,lastTrade:number){
 const valid=mark&&Date.parse(mark.at)<=until&&lastTrade<=Date.parse(mark.at);
 const unrealized=b.shares===0?0:valid?b.shares*mark!.price-b.cost:null;
 const total=unrealized===null?null:b.realized+b.dividends+unrealized;
 const marketValue=unrealized===null?null:b.cost+unrealized;
 return {...b,unrealized,total,rate:total!==null&&b.bought?total/b.bought*100:null,marketValue,totalAssets:b.cash===null||marketValue===null?null:b.cash+marketValue};
}
export function marketFor(market:Market|null|undefined,symbol:string):Market|null {
 if(!market)return null;
 if(symbol==='TQQQ')return market.splits.some(s=>s.symbol&&s.symbol!=='TQQQ')?{...market,splits:market.splits.filter(s=>!s.symbol||s.symbol==='TQQQ')}:market;
 return market.assets?.[symbol]??{price:0,at:'',source:'',marks:[],splits:market.splits.filter(s=>s.symbol===symbol)};
}
function groups(entries:Entry[]){
 const result=new Map<string,Entry[]>();
 for(const entry of entries){if(isCash(entry.kind)||entry.kind==='income')continue;const symbol=symbolOf(entry);const list=result.get(symbol)??[];list.push(entry);result.set(symbol,list);}
 return [...result];
}
export function book(entries:Entry[],market?:Market|null,until=Infinity){
 const cash=bookCursor(entries.filter(e=>isCash(e.kind)||e.kind==='income'));
 const positions=groups(entries).map(([symbol,rows])=>({symbol,...bookCursor(rows,marketFor(market,symbol)).advance(until)}));
 return aggregate(cash,positions,until);
}
function aggregate<T extends ReturnType<ReturnType<typeof bookCursor>['advance']>>(cash:ReturnType<typeof bookCursor>,positions:T[],until:number){
 const base=cash.advance(until);
 for(const p of positions)for(const key of ['shares','cost','realized','bought','fees','dividends','sold'] as const)base[key]+=p[key];
 base.average=positions.length===1?positions[0].average:null;
 base.cash=cash.funded||(!base.bought&&!base.sold&&!base.dividends)?base.deposits-base.withdrawals-base.bought+base.sold+base.dividends:null;
 return {...base,positions};
}
const markSeries=new WeakMap<Mark[],Mark[]>();
function latestDaily(market:Market,until:number):Mark|null {
 let series=markSeries.get(market.marks);
 if(!series){series=market.marks.filter(m=>m.price>0&&Number.isFinite(Date.parse(m.at))).sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));markSeries.set(market.marks,series);}
 let lo=0,hi=series.length;
 while(lo<hi){const mid=(lo+hi)>>>1;if(Date.parse(series[mid].at)<=until)lo=mid+1;else hi=mid;}
 return series[lo-1]??null;
}
function latestMark(market:Market|null,until:number):Mark|null {
 if(!market)return null;
 const prior=latestDaily(market,until),live=Date.parse(market.at);
 return market.price>0&&live<=until&&(!prior||live>=Date.parse(prior.at))?market:prior??null;
}
const brokerFeed=(q:Market)=>q.source!=='Manual quote' &&
  (q.dailySource==='Schwab'||q.source?.startsWith('嘉信')||q.source==='Schwab');
// Schwab's completed bars share the exact exchange close (including early
// closes). Live trades arrive asynchronously; tolerate the same two-minute
// skew as the quote display, but never carry a price over a missing close.
function minimumPriceTime(feeds:Market[],until:number){
 let close=-Infinity,live=-Infinity;
 for(const q of feeds){
  const daily=latestDaily(q,until);
  if(daily)close=Math.max(close,Date.parse(daily.at));
  const at=Date.parse(q.at);
  if(q.price>0&&at<=until)live=Math.max(live,at);
 }
 return Math.max(close,live-120000);
}
export function valuationCursor(entries:Entry[],market:Market|null){
 const cash=bookCursor(entries.filter(e=>isCash(e.kind)||e.kind==='income'));
 const feeds=market?[market,...Object.values(market.assets??{})].filter(brokerFeed):[];
 const assets=groups(entries).map(([symbol,rows])=>{
  const quote=marketFor(market,symbol);
  return {symbol,quote,book:bookCursor(rows,quote)};
 });
 return (mark:Mark|null,until:number,close?:number)=>{
 const minimum=close===undefined||until>close?minimumPriceTime(feeds,until):close;
 const positions=assets.map(({symbol,quote,book})=>{
  // A completed session uses the official bar in preference to a live tick
  // at the same instant, and never substitutes a previous session's price.
  const holding=book.advance(until);
  // Only positions traded after the bell need a subsequent tick. Income
  // and cash postings must not displace the session close for other assets.
  const cutoff=close!==undefined && book.lastTrade<=close?close:undefined;
  const bar=cutoff!==undefined&&quote?latestDaily(quote,cutoff):null;
  const estimate=bar&&Date.parse(bar.at)===cutoff?bar:
    mark&&mark.price>0&&(mark.symbol??'TQQQ')===symbol?mark:latestMark(quote,cutoff??until);
  const usable=estimate && (quote?.source==='Manual quote'||Date.parse(estimate.at)>=(cutoff??minimum));
  return {symbol,...singleValue(holding,usable?estimate:null,until,book.lastTrade)};
 });
 const b=aggregate(cash,positions,until);
 const known=positions.every(p=>p.unrealized!==null);
 const unrealized=known?positions.reduce((n,p)=>n+p.unrealized!,0):null;
 const total=unrealized===null?null:b.realized+b.dividends+unrealized;
 const marketValue=unrealized===null?null:b.cost+unrealized;
 return {...b,positions,unrealized,total,rate:total!==null&&b.bought?total/b.bought*100:null,marketValue,totalAssets:b.cash===null||marketValue===null?null:b.cash+marketValue};
 };
}
export function value(entries:Entry[],market:Market|null,mark:Mark|null,until=Infinity){
 return valuationCursor(valuationLedger(entries),market)(mark,until);
}

type Point=ReturnType<typeof value>&{day:string;at:string;gapReason?:string};
type DailyCache={
 quotes:[string,Market][];dates:Map<string,string>;points:Point[];includeEvents:boolean;
 lastDay:string;closes:Map<string,string>;
};
function tradingCloses(first:string,last:string){
 const closes=new Map<string,string>();
 for(let day=first;day<=last;day=nextDay(day)){
  if(isTradingDay(day))closes.set(day,closeAt(day));
 }
 return closes;
}
function gapReason(point:ReturnType<typeof value>,at:number,close?:number){
 const symbols=point.positions.filter(p=>p.unrealized===null).map(p=>p.symbol);
 const held=symbols.slice(0,3).join('、')+(symbols.length>3?' 等':'');
 if(close===undefined)return held+' 缺少有效报价';
 return held+(at>close?' 缺少收盘价或盘后成交后的报价':' 缺少当日收盘价');
}
// Ledger, split and daily arrays are immutable snapshots. They are replaced by
// the owner on edits/sync. Keep just one timeline per ledger, only in memory.
const dailyCache=new WeakMap<Entry[],DailyCache>();
export function history(entries:Entry[],market:Market|null,includeEvents=false):Point[]{
 if(!entries.length||!market)return [];
 const ledger=valuationLedger(entries);
 const first=Math.min(...ledger.map(t=>Date.parse(t.at)));
 const quotes:[string,Market][]=[['TQQQ',market],...Object.entries(market.assets??{})];
 const broker=quotes.some(([,q])=>brokerFeed(q));
 const cache=dailyCache.get(entries);
 const reuse=cache && cache.includeEvents===includeEvents && quotes.length===cache.quotes.length && quotes.every(([s,q],i)=>{
  const [name,prev]=cache.quotes[i];
  return s===name && brokerFeed(q)===brokerFeed(prev) && (q.marks===prev.marks||(!q.marks.length&&!prev.marks.length)) &&
    (q.splits===prev.splits||(!q.splits.length&&!prev.splits.length));
 });
 function include(dates:Map<string,string>,at:string){
  const time=Date.parse(at);
  if(!(time>=first))return;
  const day=newYorkDay(time),prior=dates.get(day);
  if(!prior||time>Date.parse(prior))dates.set(day,at);
 }
 const dates=reuse?cache.dates:new Map<string,string>();
 if(!reuse){
  for(const [,q] of quotes)for(const m of q.marks)include(dates,m.at);
  // Keep separate days when multiple closes or dividends arrive between
  // quotes. Partial sales require a subsequent price, even on a split day.
  if(includeEvents){
   for(const e of ledger)if(!isCash(e.kind))include(dates,e.at);
   for(const [symbol,rows] of groups(ledger)){
    const quote=marketFor(market,symbol);
    if(quote?.splits.length)for(const event of bookEvents(rows,quote))if(event.kind==='split')include(dates,event.at);
   }
  }
 }
 const days=new Map(dates);
 let changed=reuse?Infinity:-Infinity;
 for(const [i,[,q]] of quotes.entries()){
  if(q.price>0 && (!brokerFeed(q) || (Number.isFinite(Date.parse(q.at)) && isTradingDay(newYorkDay(Date.parse(q.at))))))include(days,q.at);
  if(!reuse)continue;
  const old=cache.quotes[i][1];
  if(q.at!==old.at||q.price!==old.price){
   for(const at of [q.at,old.at])if(at)changed=Math.min(changed,Date.parse(at));
  }
 }
 // Insert a real session slot even if every feed omitted that bar. Never
 // create dates after the latest observation, or on a holiday/weekend.
 let lastDay='';
 for(const day of days.keys())if(day>lastDay)lastDay=day;
 const closes=reuse && cache.lastDay===lastDay?cache.closes:
   broker && lastDay?tradingCloses(newYorkDay(first),lastDay):new Map<string,string>();
 for(const [day,close] of closes){
  const observed=days.get(day);
  if(day===lastDay && observed && Date.parse(observed)<Date.parse(close))continue;
  // Once a session ends the curve uses its close, not a later extended-
  // hours tick. Keep any actual ledger event posted after that close.
  const event=dates.get(day);
  days.set(day,event && Date.parse(event)>Date.parse(close)?observed??event:close);
 }
 const points=reuse?cache.points.filter(p=>Date.parse(p.at)<changed && days.get(p.day)===p.at):[];
 const cutoff=points.at(-1)?.day??'';
 const pending=[...days.keys()].filter(day=>day>cutoff).sort();
 if(pending.length){
  const advance=valuationCursor(ledger,market);
  for(const day of pending){
   const at=days.get(day)!;
   const time=Date.parse(at), end=Date.parse(closes.get(day)??'');
   const close=time>=end?end:undefined;
   const point=advance(null,time,close);
   points.push({...point,day,at,...(point.total===null?{gapReason:gapReason(point,time,close)}:{})});
  }
 }
 dailyCache.set(entries,{quotes,dates,points:points.slice(),includeEvents,lastDay,closes});
 return points;
}
type Peak = {amount:number|null; rate:number|null};
function recordPeak(peak:Peak,profit:number|null,cost:number){
 if(profit===null||!Number.isFinite(profit)||!(cost>0))return;
 const rate=profit/cost*100;
 if(peak.amount===null||profit>peak.amount)peak.amount=profit;
 if(peak.rate===null||rate>peak.rate)peak.rate=rate;
}
export function saleResults(entries:Entry[],market:Market|null){
 const sales:Sale[]=[];
 for(const [symbol,rows] of groups(entries))bookCursor(rows,marketFor(market,symbol),sales).advance(Infinity);
 return sales.sort(({entry:a},{entry:b})=>Date.parse(a.at)-Date.parse(b.at)||a.id.localeCompare(b.id));
}
export function profitPeaks(entries:Entry[],market:Market|null,points=history(entries,market),sales=saleResults(entries,market)){
 const floating:Peak={amount:null,rate:null}, realized:Peak={amount:null,rate:null};
 for(const point of points){
  if(point.shares>0)recordPeak(floating,point.unrealized,point.cost);
 }

 // Use each symbol's weighted costs, then replay its sale results in account
 // order. Daily valuations alone would miss sales on the same or unpriced days.
 let profit=0, soldCost=0;
 for(const sale of sales){
  profit+=sale.profit;
  soldCost+=sale.cost;
  recordPeak(realized,profit,soldCost);
 }
 return {floating,realized};
}
export function periodKey(day:string,period:string){
 if(period==='year')return day.slice(0,4);if(period==='month')return day.slice(0,7);
 if(period==='week'){const d=new Date(day+'T00:00:00Z');d.setUTCDate(d.getUTCDate()-(d.getUTCDay()+6)%7);return d.toISOString().slice(0,10)+' 周';}return day;
}
export function hasPeriodOpening(earlier:Point|undefined,boundary:string,first:string){
 return earlier ? earlier.total!==null && earlier.marketValue!==null &&
   Date.parse(boundary)-Date.parse(earlier.day)<=4*86400000 : first>=boundary;
}
export function periods(points:ReturnType<typeof history>,period:string,entries:Entry[]){
 // Open periods accumulate through the latest available valuation; complete refers
 // to valuation coverage, not whether the calendar day/week/month/year has ended.
 const groups=new Map<string,{key:string;pnl:number|null;rate:number|null;complete:boolean}>();
 const first=entries.length?tradeDay(entries[0]):'';
 let earlier:Point|undefined;
 for(const [i,p] of points.entries()){const key=periodKey(p.day,period);let g=groups.get(key);if(!g){
  earlier=points[i-1];
  g={key,pnl:null,rate:null,complete:true};groups.set(key,g);
 }
  // Period return uses beginning market value plus gross purchases during the period (not annualized/TWR).
  const opening=earlier?.marketValue??0;const buys=p.bought-(earlier?.bought??0);
  const boundary=period==='year'?key+'-01-01':period==='month'?key+'-01':key.slice(0,10);
  // An interior gap leaves a break in the curve. The period P&L depends on
  // the two endpoints, so a later valid close can restore a month or year.
  g.complete=p.total!==null && hasPeriodOpening(earlier,boundary,first);
  // Keep the first observed cumulative amount available to callers, with
  // complete=false where its opening date is unknown. Never substitute zero
  // for a recorded but unpriced opening position.
  g.pnl=p.total===null||earlier?.total===null?null:p.total-(earlier?.total??0);
  g.rate=g.complete&&g.pnl!==null&&opening+buys>0?g.pnl/(opening+buys)*100:null;
 }return [...groups.values()];
}
