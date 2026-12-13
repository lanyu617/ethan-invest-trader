import type { ResearchPlan } from './research-plan';
import { BUFFER } from './snowball';

export interface DayOrder {
  id: string;
  side: 'buy' | 'sell';
  price: number;
  shares: number;
  review: boolean;
  allocations: { sleeve: number; shares: number; day?: string }[];
}

const rolling = (sleeve: number) => Number.isInteger(sleeve) && sleeve >= 1 && sleeve <= 5;
const validPrice = (price: number) => price > 0 && Number.isSafeInteger(Math.round(price * 100))
  && Math.round(price * 100) / 100 === price;

// Preserve every distinct limit or stop. Keep the original allocations for recording fills.
function group(side: DayOrder['side'], quote: number) {
  const orders = new Map<number, DayOrder>();
  return {
    add(price: number, allocation: DayOrder['allocations'][number], triggered = false) {
      const order: DayOrder = orders.get(price) ?? {
        id: side + '-' + Math.round(price * 100), side, price, shares: 0,
        review: quote <= price, allocations: [],
      };
      order.shares += allocation.shares;
      order.review ||= triggered;
      order.allocations.push(allocation);
      orders.set(price, order);
    },
    rows() {
      // A refresh with the same allocations in a different order is still the same ticket.
      for (const { allocations } of orders.values()) {
        allocations.sort((a, b) => (a.day ?? '').localeCompare(b.day ?? '') || a.sleeve - b.sleeve);
      }
      return [...orders.values()].sort((a, b) => b.price - a.price);
    },
  };
}

function buys(plan: ResearchPlan, quote: number) {
  if (plan.status === 'paused' || !(plan.buyShares > 0) || !Number.isSafeInteger(plan.buyShares)) return [];
  const limits = group('buy', quote);
  let total = 0, cents = 0;
  for (const { sleeve, orders } of plan.orders) {
    for (const { price, shares } of orders) {
      if (shares === 0) continue;
      if (!rolling(sleeve) || !validPrice(price) || !Number.isSafeInteger(shares) || shares < 0) return [];
      limits.add(price, { sleeve, shares });
      total += shares;
      cents += Math.round(price * 100) * shares;
    }
  }
  // The budget covers simultaneous fills, including rows already at or through the limit.
  if (total !== plan.buyShares || !validPrice(plan.reserved) || !Number.isFinite(plan.available)
    || cents + Math.ceil(cents * BUFFER) > Math.round(plan.reserved * 100) || plan.reserved > plan.available) return [];
  return limits.rows();
}

function sells(plan: ResearchPlan, quote: number) {
  if (!Number.isFinite(plan.held) || !Number.isFinite(plan.core) || plan.core < 0 || plan.held < plan.core) return [];
  const stops = group('sell', quote);
  let total = 0;
  for (const lot of plan.lots) {
    if (!rolling(lot.sleeve) || !lot.eligible || lot.stop === null) continue;
    if (!plan.asOf || !lot.day || lot.day > plan.asOf || lot.peak === null || !Number.isFinite(lot.peak)
      || !(lot.activation > 0 && lot.peak >= lot.activation)
      || !validPrice(lot.stop) || lot.stop > lot.peak) return [];
    const shares = Math.floor(lot.shares);
    if (!Number.isSafeInteger(shares) || shares < 0) return [];
    if (!shares) continue;
    stops.add(lot.stop, { sleeve: lot.sleeve, shares, day: lot.day }, lot.triggered);
    total += shares;
  }
  // sellShares only counts stops already hit. Check all standing stops against the rolling position.
  return total <= plan.held - plan.core + 1e-7 ? stops.rows() : [];
}

export function dayOrders(plan: ResearchPlan): DayOrder[] {
  const { status, quote } = plan;
  if (status !== 'normal' && status !== 'resumed' && status !== 'paused') return [];
  if (quote === null || !Number.isFinite(quote) || quote <= 0) return [];
  return [...buys(plan, quote), ...sells(plan, quote)];
}
