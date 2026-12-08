import type { Market } from '../portfolio';

export function indicators(quote: Market, now = Date.now()) {
  // Existing ledger marks are contemporaneous raw prices. Reverse future splits
  // for a consistent latest-share price basis; this is not total-return data.
  const rows = quote.marks.filter(m => m.price > 0 && Date.parse(m.at) <= now)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .map(m => ({ at: m.at, price: m.price / quote.splits.filter(s => Date.parse(s.at) > Date.parse(m.at) && Date.parse(s.at) <= now).reduce((n, s) => n * s.ratio, 1) }));
  const prices = rows.map(r => r.price); const last = prices.at(-1);
  const bars = (quote.bars ?? []).filter(b => Date.parse(b.at) <= now && [b.open,b.high,b.low,b.close,b.volume].every(Number.isFinite) && b.low > 0 && b.low <= Math.min(b.open,b.close) && b.high >= Math.max(b.open,b.close) && b.volume >= 0)
    .sort((a,b) => Date.parse(a.at)-Date.parse(b.at)).map(b => {
      const factor=quote.splits.filter(s=>Date.parse(s.at)>Date.parse(b.at)&&Date.parse(s.at)<=now).reduce((n,s)=>n*s.ratio,1);
      return {...b,open:b.open/factor,high:b.high/factor,low:b.low/factor,close:b.close/factor,volume:b.volume*factor};
    });
  const continuous = bars.length >= 21 && rows.slice(-21).every((r,i)=>r.at===bars.slice(-21)[i]?.at);
  const ranges=bars.slice(1).map((b,i)=>Math.max(b.high-b.low,Math.abs(b.high-bars[i].close),Math.abs(b.low-bars[i].close)));
  const atr14Simple=continuous?ranges.slice(-14).reduce((a,b)=>a+b,0)/14:null;
  const volumeMean=continuous?bars.slice(-21,-1).reduce((n,b)=>n+b.volume,0)/20:0;
  const mean = (n: number) => prices.length >= n ? prices.slice(-n).reduce((a, b) => a + b, 0) / n : null;
  const change = (n: number) => last && prices.length > n ? (last / prices[prices.length - 1 - n] - 1) * 100 : null;
  let rsi14: number | null = null;
  if (prices.length >= 15) {
    const changes = prices.slice(-15).slice(1).map((p, i) => p - prices[prices.length - 15 + i]);
    const gain = changes.reduce((s, c) => s + Math.max(c, 0), 0), loss = changes.reduce((s, c) => s + Math.max(-c, 0), 0);
    rsi14 = gain + loss === 0 ? 50 : loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  }
  const recent = prices.slice(-253); let peak = 0, maxDrawdownPct = 0;
  for (const p of recent) { peak = Math.max(peak, p); maxDrawdownPct = Math.min(maxDrawdownPct, (p / peak - 1) * 100); }
  const returns = prices.slice(-21).slice(1).map((p, i) => Math.log(p / prices[prices.length - Math.min(21, prices.length) + i]));
  const avg = returns.reduce((a, b) => a + b, 0) / returns.length;
  const volatility20Pct = returns.length === 20 ? Math.sqrt(returns.reduce((s, r) => s + (r - avg) ** 2, 0) / 19 * 252) * 100 : null;
  return { asOf: rows.at(-1)?.at ?? null, observations: prices.length, sma20: mean(20), sma50: mean(50), sma200: mean(200),
    change5Pct: change(5), change20Pct: change(20), change60Pct: change(60), rsi14Simple: rsi14, volatility20Pct,
    maxDrawdownObservedPct: recent.length >= 2 ? maxDrawdownPct : null,
    atr14Simple, volumeRatio20:volumeMean>0?bars.at(-1)!.volume/volumeMean:null,
    high20:continuous?Math.max(...bars.slice(-20).map(b=>b.high)):null,low20:continuous?Math.min(...bars.slice(-20).map(b=>b.low)):null,
    recentBars:bars.slice(-5),recentCloses: rows.slice(-30), basis: 'split-adjusted OHLCV, excludes dividends; RSI and ATR use simple averages' };
}
