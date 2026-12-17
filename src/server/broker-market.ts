import { market } from '../../server/market.mjs';
import { withQuote, type Prices } from '../lib/broker-portfolio';
import type { Market } from '../portfolio';
import { cloudSchwab, type SchwabView } from './schwab';

export type MarketSource = (args: { symbol: string; force?: boolean }) => Promise<Market>;
export type Source = { market: MarketSource; broker?: SchwabView };

export async function brokerMarket(): Promise<Source> {
  if (!process.env.SUPABASE_URL) return { market };
  const { view, prices, daily } = await cloudSchwab().feed();
  const quotes: Prices = prices;
  return {
    broker: view,
    async market({ symbol, force }) {
      const live = quotes[symbol];
      // Keep historical split events and pre-split prices on the same basis as the ledger.
      const dailyRequest = live && daily && force ? daily(symbol).catch(() => []) : null;
      const history: Market | null = await market({ symbol, force }).catch(() => null);
      if (!live) {
        if (history) return history;
        throw Error('Missing price');
      }
      const candles = dailyRequest ? await dailyRequest : daily && !history ? await daily(symbol).catch(() => []) : [];
      const primary = withQuote(history, live)!;
      const first = candles[0]?.at;
      if (!first || (history?.bars?.at(-1)?.at ?? '') > candles.at(-1)!.at) return primary;
      const recent = candles.map(c => {
        const factor = primary.splits.reduce((n, split) => split.at > c.at ? n * split.ratio : n, 1);
        return { at:c.at, open:c.open*factor, high:c.high*factor, low:c.low*factor, close:c.close*factor, volume:c.volume/factor };
      });
      primary.bars = [...(history?.bars ?? []).filter(b => b.at < first), ...recent];
      primary.marks = [...(history?.marks ?? []).filter(m => m.at < first), ...recent.map(b => ({ at:b.at, price:b.close }))];
      primary.dailySource = 'Schwab';
      return primary;
    },
  };
}
