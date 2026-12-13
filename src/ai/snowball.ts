export interface LotRule {
  dip: number;
  rebound: number;
  fraction: number;
  widen: boolean;
  reserve: number;
}

export const BASE_RULE: LotRule = { dip: 3, rebound: 3, fraction: 10, widen: false, reserve: 0 };
export const STANDARD_RULE: LotRule = { ...BASE_RULE, fraction: 7, reserve: 20 };
export const STAGED_RULE: LotRule = { ...STANDARD_RULE, widen: true };
export const MAX_LOTS = 10;
export const BUFFER = .002;

// A cent limit is rounded down for buys and up for sells on the trade-date basis.
export function lotTarget(entry: number, rebound: number) {
  return Math.ceil(entry * (100 + rebound) - 1e-8) / 100;
}

export function nextLot(rule: LotRule, close: number, count: number, equity: number, cash: number, reserveCash: number) {
  const dip = rule.dip + (rule.widen ? Math.floor(count / 3) : 0);
  const limit = Math.floor(close * (100 - dip) + 1e-8) / 100;
  const reserve = Math.max(reserveCash, equity * rule.reserve / 100);
  const budget = Math.max(0, Math.min(equity * rule.fraction / 100, cash - reserve));
  const shares = count < MAX_LOTS && limit > 0 ? Math.floor(budget / (limit * (1 + BUFFER))) : 0;
  return { dip, limit, reserve, budget, shares };
}

// Check both the current account and the account marked at the buy limit.
export function cappedShares(order: ReturnType<typeof nextLot>, input: {
  equity: number; price: number; held: number; stress: number; existingRisk: number;
  maxPositionPct: number; maxLossPct: number;
}) {
  if (!order.shares || input.price <= input.stress) return 0;
  const mark = Math.min(input.price,order.limit);
  const equity = input.equity + input.held*(mark-input.price);
  const positionRoom = equity*input.maxPositionPct/100 - input.held*mark;
  const riskRoom = equity*input.maxLossPct/100-input.existingRisk;
  const byPosition = positionRoom/(order.limit*(1+BUFFER));
  const byRisk = riskRoom/(input.stress+order.limit*BUFFER);
  return Math.max(0, Math.floor(Math.min(order.shares,byPosition,byRisk)));
}
