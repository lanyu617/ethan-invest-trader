import { bookEvents, isCash, marketFor, symbolOf, type Entry, type Market } from '../portfolio';
import { lotTarget, STANDARD_RULE } from './snowball';

const nyDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/New_York' });
const epsilon = 1e-7;
interface Lot { day: string; price: number; cost: number; shares: number }

// Trade history has no broker lot IDs. Reconstruct the strategy's lowest-cost
// first exits independently of the portfolio's weighted-average accounting.
export function lotBook(entries: Entry[], quote: Market, now: number) {
  const today = nyDate.format(now);
  const rows = entries.filter(e => !isCash(e.kind) && symbolOf(e) === 'TQQQ');
  const lots: Lot[] = [];
  let boughtToday = false, proceedsToday = 0, closedToday = 0, pending = false;
  for (const e of bookEvents(rows, marketFor(quote, 'TQQQ'))) {
    const day = e.tradeDate ?? nyDate.format(Date.parse(e.at));
    if (Date.parse(e.at) > now) {
      if (day === today && (e.kind === 'buy' || e.kind === 'sell')) pending = true;
      continue;
    }
    if (e.kind === 'split') {
      const ratio = e.price / e.shares;
      for (const lot of lots) {
        lot.price /= ratio;
        lot.cost /= ratio;
        lot.shares *= ratio;
      }
    } else if (e.kind === 'buy') {
      const cost = (e.amount ?? e.price * e.shares + e.fee) / e.shares;
      lots.push({ day, shares: e.shares, price: e.price, cost });
      if (day === today) boughtToday = true;
    } else if (e.kind === 'sell') {
      if (day === today) proceedsToday += e.amount ?? e.price * e.shares - e.fee;
      lots.sort((a,b) => b.cost - a.cost || b.day.localeCompare(a.day));
      let remaining = e.shares;
      while (remaining > epsilon && lots.length) {
        const lot = lots[lots.length - 1];
        const removed = Math.min(remaining, lot.shares);
        remaining -= removed;
        lot.shares -= removed;
        if (lot.shares <= epsilon) {
          lots.pop();
          if (day === today && lot.day !== today) closedToday++;
        }
      }
    }
  }
  const positions = lots.map(lot => ({
    ...lot, target: lotTarget(lot.price, STANDARD_RULE.rebound),
    eligible: lot.day < today, whole: Math.floor(lot.shares + 1e-9),
  })).sort((a,b) => a.target-b.target || a.day.localeCompare(b.day));
  return { positions, boughtToday, proceedsToday, closedToday, pending };
}

export type LotBook = ReturnType<typeof lotBook>;
