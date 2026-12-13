import type { RiskPlan } from './plan';
import type { LotBook } from './lot-book';

interface TradeIdea {
  price: number | null;
  shares: number;
  condition: string;
}

const wait = (condition: string): TradeIdea => ({ price: null, shares: 0, condition });
// Split the eligible whole shares into two tranches, keeping a single share usable.
const firstTranche = (shares: number) => Math.max(1, Math.floor(shares / 2));

export function pullbackPrice(sma20: number | null, entry: number | null, stop: number | null) {
  const price = Math.floor((sma20 ?? 0) * 100) / 100;
  return entry !== null && stop !== null && price > stop && price <= entry ? price : null;
}

export function tradeIdeas(plan: RiskPlan, heldShares: number, sma20: number | null, high20: number | null, lots?: LotBook) {
  const { entry, stop } = plan;
  if (!plan.tradeDataReady || entry === null) {
    const reason = plan.marketStatus === 'regular' ? '补全账户估值并更新行情后重新分析。' : '常规交易时段取得新报价后重新分析。';
    return { buy: wait(reason), sell: wait(reason) };
  }

  let buy = wait(plan.maxShares > 0 ? '20日均线未形成介于风险参考价与现价之间的回踩买点。' : '当前趋势、现金或风险额度未满足新增条件。');
  const price = pullbackPrice(sma20, entry, stop);
  const cycle = plan.cycle;
  if (cycle) {
    buy = cycle.shares && cycle.limit!==null
      ? { price:cycle.limit,shares:cycle.shares,condition:cycle.reached?'当前报价已到买入区，按券商现价复核一批，避免重复买入。':'等待报价回落至参考价或更低，成交后按实际买价计算反弹目标。' }
      : wait(plan.reasons.join('；') || '本次暂无可买批次。');
  } else if (plan.action === 'conditional_buy' && price !== null && plan.maxShares > 0) {
    buy = { price, shares: firstTranche(plan.maxShares), condition: '回踩20日均线后核实企稳及QQQ趋势，再按最新报价测算。首批取可买整股的一半（至少1股）。' };
  }

  const held = Math.floor(heldShares);
  let sell = wait(held > 0 ? '近期高点未提供高于现价的减仓参考位，等待新条件。' : '当前没有可卖的 TQQQ 整股。');
  if (held > 0 && plan.action === 'review_reduce' && plan.excessPosition !== null) {
    const priorShares = lots ? lots.positions.reduce((n,p)=>n+(p.eligible?p.whole:0),0) : held;
    const shares = Math.min(held, priorShares, Math.ceil(plan.excessPosition / entry));
    sell = shares ? { price: Math.round(entry * 100) / 100, shares, condition: '超出自设上限，按当前报价核对可减持的旧批次。与反弹卖出量不可叠加，成交后重算仓位。' }
      : wait('超出自设上限，暂无可减持的旧批次整股。');
  } else if (cycle) {
    const eligible = lots?.positions.filter(p=>p.eligible && p.whole>0) ?? [];
    const first = eligible[0];
    if (first) {
      const reached = first.target<=entry;
      const group = eligible.filter(p=>p.target<=Math.max(entry,first.target));
      sell = {
        price:reached?Math.floor(entry*100)/100:first.target,
        shares:group.reduce((sum,p)=>sum+p.whole,0),
        condition:reached?'当前报价达到 '+group.length+' 批目标，核对这些批次的可卖整股及实际成交价。':'等待最低一档反弹目标，优先回收该档资金。',
      };
    } else sell = wait(held ? '今日买入的批次次日再评估，碎股单独核对。':'暂无可卖整股。');
  } else if (held > 0 && high20 !== null && high20 > entry) {
    sell = { price: Math.ceil(high20 * 100) / 100, shares: firstTranche(held), condition: '反弹至近20日高点后核实受阻，并刷新报价，再评估减持现有整股的一半（至少1股）。若突破则重新分析。' };
  }
  return { buy, sell };
}
