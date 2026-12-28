import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/client-api';
import { tradingSession } from '../ai/market-session';
import type { Prices } from '../lib/broker-portfolio';
import {rememberQuotes,type QuoteHistory} from '../lib/display-quotes';

// This is the previous committed frame only. Updating this memory must
// neither trigger a second portfolio render nor alter the live price feed.
export function useQuoteHistory(connected:boolean,scope:string|undefined,prices:Prices,expected:string[],watch?:string[]){
  const previous=useRef<QuoteHistory|undefined>(undefined);
  const symbols=[...new Set([...expected,...(watch??[])])].join(',');
  useEffect(()=>{
    previous.current=rememberQuotes(previous.current,connected?scope:undefined,symbols.split(','),prices);
  },[connected,scope,symbols,prices]);
  return connected && scope && previous.current?.scope===scope ? previous.current.rows : undefined;
}

export function useLivePrices(enabled: boolean, snapshotAt?: number, watch='', owner='') {
  const [feed, setFeed] = useState<{prices: Prices; failed: boolean;owner:string}>({ prices: {}, failed: false,owner });
  useEffect(() => {
    if (!enabled) return;
    let done = false, pending = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      if (done || document.hidden || pending) return;
      pending = true;
      clearTimeout(timer);
      try {
        const prices = await api<Prices>('schwab', 'POST', { mode: 'quotes',watch:watch?watch.split(','):[] });
        if (!done) setFeed({ prices, failed: !Object.keys(prices).length,owner });
      } catch {
        if (!done) setFeed({ prices: {}, failed: true,owner });
      } finally {
        pending = false;
        const now = Date.now(), start = Date.parse(tradingSession(now).start);
        if (!done) timer = setTimeout(refresh, start <= now ? 15000 : Math.min(300000, start - now + 1000));
      }
    }
    void refresh();
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('online', refresh);
    return () => {
      done = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('online', refresh);
    };
  }, [enabled, snapshotAt,watch,owner]);
  return enabled && feed.owner===owner ? feed : { prices: {}, failed: false };
}
