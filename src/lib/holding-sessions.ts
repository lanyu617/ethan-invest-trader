import {earlyClose, marketTime, newYorkDay} from '../ai/market-clock.mjs';
import {isTradingDay, nextDay} from '../ai/market-session';
import {symbolOf, tradeDay, validSymbol, valuationLedger, type Entry} from '../portfolio';

const benchmarks=['TQQQ','QQQ','SPY'];

// Replay the ledger once. Only the symbols still held at the end of each
// session need a close. An empty list means the security traded but never
// required an official close (for example, a same-day round trip). Benchmarks
// also need the close preceding the first entry, including initial funding.
export function requiredCloses(entries:Entry[],now:number):Map<string,string[]> {
  const result=new Map<string,string[]>();
  if(!entries.length||!Number.isFinite(now))return result;
  let first='';
  const trades=valuationLedger(entries).flatMap(entry=>{
    const symbol=symbolOf(entry),at=Date.parse(entry.at);
    if(!Number.isFinite(at)||at>now)return [];
    const day=tradeDay(entry);
    if(!first||day<first)first=day;
    if((entry.kind!=='buy' && entry.kind!=='sell' && entry.kind!=='split')||!validSymbol(symbol))return [];
    if(benchmarks.includes(symbol))return [];
    if(entry.kind!=='split' && !result.has(symbol))result.set(symbol,[]);
    return [{entry,symbol,at,day}];
  }).sort((a,b)=>a.at-b.at||a.entry.id.localeCompare(b.entry.id));
  if(!first)return result;
  for(const symbol of benchmarks)result.set(symbol,[]);
  do{first=nextDay(first,-1);}while(!isTradingDay(first));
  const held=new Map<string,{shares:number;lastTrade:number}>();
  const today=newYorkDay(now);
  let i=0;
  for(let day=first;day<=today;day=nextDay(day)){
    while(i<trades.length && trades[i].day===day){
      const {entry,symbol,at}=trades[i++];
      const previous=held.get(symbol)?.shares??0;
      const shares=entry.kind==='split'?previous*entry.price/entry.shares:
        previous+(entry.kind==='buy'?entry.shares:-entry.shares);
      if(shares<1e-7)held.delete(symbol);
      else held.set(symbol,{shares,lastTrade:at});
    }
    if(!isTradingDay(day))continue;
    const close=Date.parse(marketTime(day,earlyClose(day)?13:16));
    if(close>now)break;
    for(const symbol of benchmarks)result.get(symbol)!.push(day);
    // After-hours trades need a later tick. Refreshing that day's official
    // close cannot price them and would cause a permanent retry loop.
    for(const [symbol,position] of held){
      if(position.lastTrade<=close)result.get(symbol)?.push(day);
    }
  }
  return result;
}
