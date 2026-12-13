import { BUFFER } from './snowball';

export const RECOVERY_FEE = .001;
export interface RecoveryInput {
  held: number;
  average: number;
  price: number;
  cash: number;
  reboundPct: number;
}

// Snap only within floating point roundoff of an integer. The ceiling
// for a share count must not turn an exact boundary into an extra share.
function snap(n: number) {
  const integer = Math.round(n);
  return Math.abs(integer - n) <= 8 * Number.EPSILON * Math.max(1, Math.abs(n)) ? integer : n;
}

/** Local account-level scenario only. Existing average includes acquisition
 * fees. The cash buffer includes the entry fee, so never add both to cost. */
export function calculateRecovery({ held, average, price, cash, reboundPct }: RecoveryInput) {
  if (![held, average, price, cash, reboundPct].every(x => Number.isFinite(x) && x >= 0 && x <= 1e9) ||
      !held || !average || price < .01 || reboundPct > 1000) return null;

  const entryCost = price * (1 + RECOVERY_FEE);
  const reservedUnit = price * (1 + BUFFER);
  const capacity = Math.floor(snap(cash / reservedUnit));
  const targetPrice = price * (1 + reboundPct / 100);
  const netTarget = targetPrice * (1 - RECOVERY_FEE);
  const deficit = held * (average - netTarget);
  const gain = netTarget - entryCost;
  // A finite solution requires enough net proceeds per extra share to
  // cover the old shortfall. Never suggest buying out of a negative spread.
  const needed = deficit <= 0 ? 0 : gain <= 0 ? null : Math.ceil(snap(deficit / gain));
  if (needed !== null && !Number.isSafeInteger(needed)) return null;

  const trial = needed === null ? 0 : Math.min(capacity, needed);
  const cost = held * average + trial * entryCost;
  const total = held + trial;
  const newAverage = cost / total;
  const requiredPct = (basis: number) => 100 * Math.max(0, basis / (price * (1 - RECOVERY_FEE)) - 1);
  return {
    needed, capacity, trial, newAverage, targetPrice,
    reserved: trial * reservedUnit,
    beforePct: requiredPct(average), afterPct: requiredPct(newAverage),
    breakEven: Math.ceil(snap(newAverage * 100 / (1 - RECOVERY_FEE))) / 100,
    targetPnl: total * netTarget - cost,
    downPnl: total * price * .9 * (1 - RECOVERY_FEE) - cost,
    downBefore: held * (price * .9 * (1 - RECOVERY_FEE) - average),
  };
}
