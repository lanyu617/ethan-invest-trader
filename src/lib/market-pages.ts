import { isCash, symbolOf, validSymbol, type Entry, type Market } from '../portfolio';
import { requiredCloses } from './holding-sessions';
import { earlyClose, marketTime } from '../ai/market-clock.mjs';
import { isTradingDay, nextDay, tradingSession } from '../ai/market-session';
import type { SchwabView } from '../server/schwab';

// Only opaque identifiers already present in the authenticated workspace.
// Do not combine historical prices across account changes or authorizations.
export function marketScope(view:SchwabView){
  const accounts=view.snapshot?.accounts;
  if(!accounts?.length || accounts.some(a=>!a.id))return undefined;
  return JSON.stringify([view.authorized??null,accounts.map(a=>a.id).sort()]);
}

// An intraday round trip can introduce a new historical symbol even when
// the set of currently held positions stays unchanged between snapshots.
export function observedMarket(view:SchwabView){
  const accounts=view.snapshot?.accounts??[];
  const active=currentSymbols(accounts.flatMap(a=>a.positions.map(p=>p.symbol))).sort();
  const entries=accounts.length===1 && !accounts[0].mismatch?accounts[0].history?.entries:undefined;
  const traded=new Set(entries?.filter(e=>!isCash(e.kind)&&e.kind!=='income').map(symbolOf));
  return {scope:marketScope(view),active,entries,
    key:JSON.stringify([active,[...traded].sort(),entries?.length,entries?.[0]?.at])};
}

export function previousMarketClose(now:number) {
  let day=nextDay(tradingSession(now).day,-1);
  while(!isTradingDay(day)) day=nextDay(day,-1);
  return Date.parse(marketTime(day,earlyClose(day)?13:16));
}

// Include early closes and exchange holidays. When the app stays open, a new
// live tick must not be the only surviving record of yesterday's closing price.
export function historyDue(market:Market|null, lastAttempt:number, now:number,repairing=false) {
  const elapsed=now-lastAttempt;
  if(elapsed<60000) return false;
  if(!market) return elapsed>=15*60000;
  const close=previousMarketClose(now);
  if(now<close+60000) return false;
  if(lastAttempt<close || (lastAttempt<close+600000 && now>=close+600000)) return true;
  if(repairing || elapsed<15*60000) return false;
  return [market,...Object.values(market.assets??{})].some(q=>
    !q.marks.length || (q.source!=='嘉信历史收盘' && Date.parse(q.marks.at(-1)!.at)<close));
}

export const marketPageSize=10;
export function currentSymbols(held:string[]) {
  return [...new Set(['TQQQ','QQQ','SPY',...held.filter(validSymbol)])];
}

export type MarketPage = {
  assets?:Record<string,Market>;
  next?:number;
  snapshotAt?:number;
  scope?:string;
  missing?:string[];
};

// Publish only a fully assembled timeline. A scheduled sync can advance the
// snapshot between two pages, in which case their ordered symbols may differ.
export async function loadMarketPages(read:(offset:number)=>Promise<MarketPage>,isCurrent:()=>boolean) {
  for(let attempt=0;attempt<2;attempt++){
    const page=await read(0) as Market & MarketPage;
    const {next,snapshotAt,missing,scope,...market}=page;
    let offset=next;
    const gaps=new Set(missing);
    while(offset!==undefined && isCurrent()){
      const part=await read(offset);
      if(part.snapshotAt!==snapshotAt || part.scope!==scope) break;
      Object.assign(market.assets??={},part.assets);
      for(const symbol of part.missing??[]) gaps.add(symbol);
      if(part.next!==undefined && part.next<=offset) throw Error('无效的行情分页');
      offset=part.next;
    }
    if(!isCurrent()) return null;
    if(offset===undefined) {
      if(gaps.size && !market.price && !Object.keys(market.assets??{}).length) throw Error('行情暂不可用。');
      return {market,missing:gaps.size,gaps:[...gaps],scope,snapshotAt};
    }
  }
  throw Error('嘉信账户已更新，请重新刷新行情。');
}

type MarketLoad=NonNullable<Awaited<ReturnType<typeof loadMarketPages>>>;
export type SavedMarket={market:Market;scope?:string};
function validatedCloses(old?:Market) {
  if(old?.dailySource!=='Schwab')return [];
  return old.marks.filter(p=>p.price>0 && Number.isFinite(p.price) && Number.isFinite(Date.parse(p.at)));
}

function mergeSymbol(previous?:Market,next?:Market):Market|undefined {
  const known=validatedCloses(previous);
  if(!known.length)return next;
  // No live quote in this response: only retain dated closes, never a live
  // price from the previous request disguised as a current tick.
  if(!next?.price){
    return {...known.at(-1)!,dailySource:'Schwab',source:'嘉信历史收盘',marks:known,splits:[]};
  }
  if(next.dailySource!=='Schwab')return next;
  const rows=new Map(next.marks.map(p=>[p.at,p]));
  // A changed close could indicate a split adjustment. Prefer the new series
  // by itself if the two vintages disagree.
  if(known.some(p=>rows.has(p.at)&&rows.get(p.at)!.price!==p.price))return next;
  for(const p of known)if(!rows.has(p.at))rows.set(p.at,p);
  return rows.size===next.marks.length?next:{...next,marks:[...rows.values()].sort((a,b)=>a.at.localeCompare(b.at))};
}

export function mergeHistory(previous:SavedMarket|null,result:MarketLoad,repair?:string[]) {
  if(!previous || !result.scope || previous.scope!==result.scope)return result.market;
  const {assets:prior,...root}=previous.market;
  const {assets:incoming,...fresh}=result.market;
  const assets:Record<string,Market>=repair?{...prior}:{};
  const symbols=repair??[...new Set(['TQQQ',...Object.keys(incoming??{}),...result.gaps])];
  for(const symbol of symbols){
    if(symbol==='TQQQ')continue;
    const next=mergeSymbol(prior?.[symbol],incoming?.[symbol]);
    if(next)assets[symbol]=next;
  }
  return {...(symbols.includes('TQQQ')?mergeSymbol(root,fresh)??fresh:root),assets};
}

// Completed bars use the exact US exchange close. Do not accept a tick
// from another hour as a replacement, even if it has the right date.
function missingDay(q:Market|undefined,now:number,required?:string[]){
  if(required){
    const validDays=new Set(q?.marks.filter(p=>Number.isFinite(p.price)&&p.price>0).map(p=>Date.parse(p.at)));
    return required.find(day=>{
      const bell=Date.parse(marketTime(day,earlyClose(day)?13:16));
      return now-bell>60000 && !validDays.has(bell);
    });
  }
  if(!q?.marks.length)return;
  for(let i=1;i<q.marks.length;i++){
    if(Date.parse(q.marks[i].at)-Date.parse(q.marks[i-1].at)<36*3600000)continue;
    const end=q.marks[i].at.slice(0,10);
    let d=nextDay(q.marks[i-1].at.slice(0,10));
    while(d<end&&!isTradingDay(d))d=nextDay(d);
    if(d<end)return d;
  }
  const close=previousMarketClose(now);
  if(q.source!=='嘉信历史收盘'&&now-close>60000&&Date.parse(q.marks.at(-1)!.at)<close)
    return new Date(close).toISOString().slice(0,10);
}

export function missingSession(q:Market|undefined,now:number,required?:string[]){
  const day=missingDay(q,now,required);
  if(day)return '缺少 '+day+' 收盘价';
  return !q?.marks.length && !required?'缺少日线':'等待实时报价';
}

export function marketRequirements(entries:Entry[]|undefined,now:number){
  return entries?.length?requiredCloses(entries,now):undefined;
}

export function repairSymbols(market:Market,missing:string[],now:number,required?:Map<string,string[]>,active?:string[]) {
  const quotes:Record<string,Market>={TQQQ:market,...market.assets};
  const gaps=new Set<string>();
  for(const symbol of new Set([...missing,...Object.keys(quotes),...(required?.keys()??[])])){
    const q=quotes[symbol],days=required?.get(symbol);
    // An exited holding needs history only. A complete, previously verified
    // series still covers it if a later request for that symbol fails.
    const historicalOnly=days && active && !active.includes(symbol);
    // The server also flags a live quote with an empty daily series. A new
    // holding may not yet have reached its first closing bell.
    const hasLive=days && q?.price>0 && q.source!=='嘉信历史收盘';
    if(missing.includes(symbol) && !historicalOnly && !hasLive){gaps.add(symbol);continue;}
    if(!days && q?.dailySource!=='Schwab')continue;
    if((!days && !q?.marks.length) || missingDay(q,now,days))gaps.add(symbol);
  }
  return [...gaps];
}
