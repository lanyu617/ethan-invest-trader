import type { Market } from '../portfolio';
import { indicators } from './metrics';
import { tradeIdeas } from './trade-ideas';
import type { RiskPlan } from './plan';
import type { RiskSettings } from './types';

// Scenario comparisons, not orders or recommended allocations. All targets retain
// other holdings and respect cash (including the same 0.2% friction as riskPlan).
export function tradingContext(input: { cash: number | null; assets: number | null; heldShares: number; quote: Market; risk: RiskSettings; plan: RiskPlan }, now = Date.now()) {
  const { cash, assets, heldShares, quote, risk, plan } = input;
  const m = indicators(quote, now);
  const usable = assets !== null && assets > 0 && cash !== null && Number.isFinite(cash) && plan.entry !== null && plan.stop !== null && plan.existingRisk !== null;
  const perShare = plan.entry !== null && plan.stop !== null ? plan.entry - plan.stop + plan.entry * .002 : null;
  const heldScenario = heldShares * (Math.min(quote.price, 2 * (m.atr14Simple ?? 0)) + quote.price * .002);
  const otherRisk = plan.existingRisk === null ? null : Math.max(0, plan.existingRisk - heldScenario);
  const scenarios = [...new Set([...([25, 50, 75, 100].filter(pct => pct <= risk.maxPositionPct)), risk.maxPositionPct])].sort((a,b)=>a-b).map(targetPct => {
    if (!usable || perShare === null || otherRisk === null) return { targetPct, shares: null, actualPct: null, changeShares: null, loss: null, lossPct: null, withinRisk: false, canAddNow: false };
    const affordable = heldShares + Math.floor(Math.max(0, cash! - risk.reserveCash) / (plan.entry! * 1.002));
    const shares = Math.max(0, Math.floor(Math.min(assets! * targetPct / 100 / plan.entry!, affordable)));
    const changeShares = shares - heldShares;
    const loss = otherRisk + shares * perShare;
    const withinRisk = plan.riskBudget !== null && loss <= plan.riskBudget;
    return { targetPct, shares, actualPct: shares * plan.entry! / assets! * 100, changeShares, loss, lossPct: loss / assets! * 100, withinRisk,
      canAddNow: changeShares > 0 && withinRisk && plan.action === 'conditional_buy' && changeShares <= plan.maxShares };
  });
  return { style: 'TQQQ 波动交易；允许在条件满足时重仓或接近满仓，仓位比例本身不是卖出信号',
    currentPositionPct: assets !== null && assets > 0 && plan.entry !== null ? heldShares * plan.entry / assets * 100 : null,
    riskSettings: risk, ideas: tradeIdeas(plan, heldShares, m.sma20, m.high20),
    levels: { asOf: m.asOf, sma20: m.sma20, sma50: m.sma50, high20: m.high20, low20: m.low20, atr14: m.atr14Simple }, scenarios,
    assumptions: ['目标档位仅用于比较，并非建议仓位；实际比例受现金、保留现金、其他持仓、整股和交易摩擦约束。', '场景损失为现价到2ATR参考价的全账户估算，不是最大亏损保证；不计减仓费用、跳空与流动性恶化。', 'canAddNow 为否时只能列出后续观察条件，更新行情并重新测算后才评估新增仓位。'] };
}
