import { market as localMarket } from '../../server/market.mjs';
import { withQuote, type Prices } from '../lib/broker-portfolio';
import type { Market } from '../portfolio';
import { cloudSchwab, type SchwabView } from './schwab';

export type MarketSource = (args: { symbol: string; force?: boolean }) => Promise<Market>;
export type Source = { market: MarketSource; broker?: SchwabView };

export async function brokerMarket(): Promise<Source> {
  if (!process.env.SUPABASE_URL && process.env.NODE_ENV !== 'production') return { market: localMarket };
  return schwabSource(await cloudSchwab().feed());
}

// A missing Schwab quote stays missing. The independent paper accounts have their own feeds.
export function schwabSource({ view, prices, daily }: Awaited<ReturnType<ReturnType<typeof cloudSchwab>['feed']>>): Source {
  const quotes: Prices = prices;
  return {
    broker: view,
    async market({ symbol }) {
      const live = quotes[symbol];
      if (!live || !daily) throw Error('嘉信报价暂不可用');
      const bars = await daily(symbol).catch(() => []);
      const marks = bars.map(({at, close}) => ({at, price:close}));
      return { ...withQuote(null, live)!, marks, bars, dailySource:'Schwab' };
    },
  };
}
