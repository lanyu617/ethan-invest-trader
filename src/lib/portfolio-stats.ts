import { history, periods, profitPeaks, saleResults, value, type Entry, type Market } from '../portfolio';

// The overview and the review page use one timeline, including events more
// recent than the latest quote. A partial sale still needs a new valuation.
export function portfolioStats(entries: Entry[], market: Market | null, fallbackSplits: Market['splits'] = []) {
  const valuation = market ?? { price: 0, at: '', source: '', marks: [], splits: fallbackSplits };
  const b = value(entries, valuation, null);
  const points = history(entries, valuation, true);
  const sales = saleResults(entries, valuation);
  const peaks = profitPeaks(entries, valuation, points, sales);
  const latestDay = periods(points.slice(-2), 'day', entries).at(-1);
  const daily = latestDay?.complete && latestDay.pnl !== null && b.bought > 0
    ? { ...latestDay, pnl: latestDay.pnl } : null;
  const curve = points.filter(p => p.bought > 0).map(p => ({ day: p.day, n: p.total, gapReason:p.gapReason }));
  return { b, points, peaks, daily, curve, sales };
}
