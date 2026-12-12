import type { RiskPlan } from './plan';

interface TradeIdea {
  price: number | null;
  shares: number;
  condition: string;
}

const wait = (condition: string): TradeIdea => ({ price: null, shares: 0, condition });
// Split the eligible whole shares into two tranches, keeping a single share usable.
const firstTranche = (shares: number) => Math.max(1, Math.floor(shares / 2));

export function tradeIdeas(plan: RiskPlan, heldShares: number, sma20: number | null, high20: number | null) {
  const { entry, stop } = plan;
  if (!plan.tradeDataReady || entry === null) {
    const reason = plan.marketStatus === 'regular' ? '补全账户估值并更新行情后重新分析。' : '常规交易时段取得新报价后重新分析。';
    return { buy: wait(reason), sell: wait(reason) };
  }

  let buy = wait('当前趋势、现金或风险额度未满足新增条件。');
  if (plan.action === 'conditional_buy' && stop !== null && plan.maxShares > 0) {
    const price = Math.floor((sma20 ?? 0) * 100) / 100;
    buy = price > stop && price <= entry
      ? { price, shares: firstTranche(plan.maxShares), condition: '回踩20日均线并企稳、QQQ趋势仍成立时，按新增整股上限的一半分批买入（至少1股）。高于参考价时重新测算。' }
      : wait('20日均线未形成介于风险参考价与现价之间的回踩买点。');
  }

  const held = Math.floor(heldShares);
  let sell = wait(held > 0 ? '近期高点未提供高于现价的减仓参考位，等待新条件。' : '当前没有可卖的 TQQQ 整股。');
  if (held > 0 && plan.action === 'review_reduce' && plan.excessPosition !== null) {
    const shares = Math.min(held, Math.ceil(plan.excessPosition / entry));
    sell = { price: Math.round(entry * 100) / 100, shares, condition: '若决定调回自设仓位上限，按本次报价估算需减持的整股数。成交前复核仓位。' };
  } else if (held > 0 && high20 !== null && high20 > entry) {
    sell = { price: Math.ceil(high20 * 100) / 100, shares: firstTranche(held), condition: '反弹至近20日高点附近并受阻时，考虑先减持现有整股的一半（至少1股）。若突破则重新评估。' };
  }
  return { buy, sell };
}
