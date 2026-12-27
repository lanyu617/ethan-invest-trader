import { useEffect, useState } from 'react';
import { api } from '../lib/client-api';
import { tradingSession } from '../ai/market-session';
import type { Prices } from '../lib/broker-portfolio';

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
