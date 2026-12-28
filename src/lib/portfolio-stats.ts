import { history, marketFor, periods, profitPeaks, saleResults, valuationCursor, valuationLedger, value, type Entry, type Market } from '../portfolio';
import { tradingSession } from '../ai/market-session';
import { newYorkDay } from '../ai/market-clock.mjs';
import { previousMarketClose } from './market-pages';

// Extended-hours trades arrive asynchronously. If they cannot value the
// whole portfolio, display a single dated close for every holding instead.
// Never change the quote feed, the live valuation rules or historical P&L.
export function displayBalance(entries:Entry[],market:Market,now=Date.now()){
  const current={b:value(entries,market,null),closeDay:null};
  if(current.b.total!==null || !Number.isFinite(now) || now>=Date.parse(tradingSession(now).start))return current;
  const close=previousMarketClose(now);
  const closeDay=newYorkDay(close);
  if(closeDay!==newYorkDay(now))return current;
  const ledger=valuationLedger(entries);
  if(ledger.some(e=>(e.kind==='buy'||e.kind==='sell'||e.kind==='split') && Date.parse(e.at)>close))return current;
  for(const position of current.b.positions){
    if(!position.shares)continue;
    const q=marketFor(market,position.symbol);
    if(q?.dailySource!=='Schwab' || q.source==='Manual quote' || q.splits.some(s=>Date.parse(s.at)>close))return current;
    const mark=q.marks.at(-1);
    if(!mark || Date.parse(mark.at)!==close || !Number.isFinite(mark.price) || mark.price<=0)return current;
  }
  // Keep cash and income postings while using the regular-session cutoff.
  const b=valuationCursor(ledger,market)(null,Infinity,close);
  return b.total===null?current:{b,closeDay};
}

// The overview and the review page use one timeline, including events more
// recent than the latest quote. A partial sale still needs a new valuation.
export function portfolioStats(entries: Entry[], market: Market | null, fallbackSplits: Market['splits'] = []) {
  const valuation = market ?? { price: 0, at: '', source: '', marks: [], splits: fallbackSplits };
  const {b,closeDay} = displayBalance(entries, valuation);
  const points = history(entries, valuation, true);
  const sales = saleResults(entries, valuation);
  const peaks = profitPeaks(entries, valuation, points, sales);
  const latestDay = periods(points.slice(-2), 'day', entries).at(-1);
  const daily = latestDay?.complete && latestDay.pnl !== null && b.bought > 0
    ? { ...latestDay, pnl: latestDay.pnl } : null;
  const curve = points.filter(p => p.bought > 0).map(p => ({ day: p.day, n: p.total, gapReason:p.gapReason }));
  return { b, closeDay, points, peaks, daily, curve, sales };
}
