import { earlyClose, marketTime, newYorkDay } from '../ai/market-clock.mjs';
import { isTradingDay, nextDay, tradingSession } from '../ai/market-session';
import type { Bar } from '../portfolio';

type Cached = { expires:number; data:Promise<Bar[]>|Bar[] };

// Warm-worker cache of completed candles only. The caller supplies an opaque
// per-authorization namespace. Never retain a vault, token or account snapshot.
export function dailyCache(clock=()=>Date.now(),capacity=96) {
  const cache=new Map<string,Cached>();
  return async (scope:string,symbol:string,years:number,load:()=>Promise<Bar[]>,force=false) => {
    const now=clock(), day=newYorkDay(now);
    const session=tradingSession(now);
    // The session id changes at the bell, including on early-close dates.
    // A new calendar day also invalidates overnight corporate-action data.
    const key=[scope,day,session.day,symbol,years].join(':');
    const prior=cache.get(key);
    if(prior && prior.expires>now && (!force || prior.expires===Infinity)) {
      cache.delete(key);
      cache.set(key,prior);
      return prior.data;
    }
    cache.delete(key);
    if(cache.size>=capacity) cache.delete(cache.keys().next().value!);
    const entry:Cached={expires:Infinity,data:Promise.resolve().then(load)};
    cache.set(key,entry);
    try {
      const rows=await entry.data;
      if(!rows.length) {
        if(cache.get(key)===entry) cache.delete(key);
        return rows;
      }
      let closed=nextDay(session.day,-1);
      while(!isTradingDay(closed)) closed=nextDay(closed,-1);
      const bell=Date.parse(marketTime(closed,earlyClose(closed)?13:16));
      // Refetch missing/delayed closes, and allow just-published prices to settle.
      const settled=Date.parse(rows.at(-1)!.at)===bell && now-bell>=10*60000;
      entry.data=rows; // Release the request-scoped promise and its async context.
      entry.expires=now+(settled?60*60000:60000);
      return rows;
    } catch(error) {
      if(cache.get(key)===entry) cache.delete(key);
      throw error;
    }
  };
}

export const cachedDaily=dailyCache();
