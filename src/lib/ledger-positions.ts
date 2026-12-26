import { symbolOf, tradeDay, type Sale, type value } from '../portfolio';

type Position = ReturnType<typeof value>['positions'][number];

// Use the final ledger balance, including splits. A sale alone may be a
// partial exit and a zero-share dividend record may never have been held.
export function ledgerPositions(positions: Position[], sales: Iterable<Sale>) {
  const sold = new Map<string,string>();
  for (const {entry} of sales) {
    const code = symbolOf(entry);
    const day = tradeDay(entry);
    if (day > (sold.get(code) ?? '')) sold.set(code, day);
  }
  const held = positions.filter(p => p.shares > 0).sort((a,b) => a.symbol.localeCompare(b.symbol));
  const closed = positions.flatMap(p => {
    const lastSold = sold.get(p.symbol);
    return p.shares === 0 && lastSold ? [{...p, lastSold}] : [];
  }).sort((a,b) => b.lastSold.localeCompare(a.lastSold) || a.symbol.localeCompare(b.symbol));
  return {held, closed};
}
