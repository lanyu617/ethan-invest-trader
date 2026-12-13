import type { Market } from '../portfolio';
import type { RiskSettings } from './types';
import { indicators } from './metrics';
import { pullbackPrice } from './trade-ideas';
import { BUFFER, MAX_LOTS, nextLot, cappedShares, STANDARD_RULE, STAGED_RULE } from './snowball';
import type { LotBook } from './lot-book';
import { confirmedSession } from './market-session';

export interface RiskPlan {
  version: 2 | 3 | 4; action: 'observe' | 'review_reduce' | 'conditional_buy';
  cycle?: {
    priorClose: number | null; dip: number; rebound: number; fraction: number;
    count: number; slots: number; reserve: number | null; limit: number | null;
    shares: number; boughtToday: boolean; reached: boolean; availableCash: number | null;
  };
  horizonSessions: number; quoteAt: string; dailyAt: string | null;
  marketStatus: 'regular' | 'outside_regular' | 'unknown';
  tradeDataReady: boolean;
  entry: number | null; stop: number | null; riskBudget: number | null;
  existingRisk: number | null; remainingRisk: number | null; maxShares: number; maxAmount: number;
  excessPosition: number | null; reasons: string[]; assumptions: string[];
}
export const ACTION_LABELS = { observe:'暂不新增 · 评估持有与退出',review_reduce:'核对自设仓位上限',conditional_buy:'可评估条件式买入' };
export function riskPlan(input: { cash: number | null; assets: number | null; positions: {symbol:string;shares:number}[]; quotes:Record<string,Market>; risk:RiskSettings; lots?: LotBook }, now=Date.now()):RiskPlan {
  const {cash,assets,positions,quotes,risk}=input;const q=quotes.TQQQ;const m=q?indicators(q,now):null;
  const usable=(v:number|null|undefined):v is number=>typeof v==='number'&&Number.isFinite(v)&&v>0;
  const recent=(v:Market|undefined)=>!!v&&usable(v.price)&&Number.isFinite(Date.parse(v.at))&&now-Date.parse(v.at)>=-60000&&now-Date.parse(v.at)<=20*60000;
  const daily=(v:Market|undefined)=>{if(!v)return false;const x=indicators(v,now);return x.asOf!==null&&now-Date.parse(x.asOf)<=4*86400000&&usable(x.atr14Simple);};
  const session=q?.session;
  const regular=risk.research
    ? confirmedSession(session,now) && confirmedSession(quotes.QQQ?.session,now)
    : session && now>=Date.parse(session.start) && now<Date.parse(session.end);
  const marketStatus:RiskPlan['marketStatus']=!session?'unknown':regular?'regular':'outside_regular';
  const reasons:string[]=[];
  const valuationValid=usable(assets)&&typeof cash==='number'&&Number.isFinite(cash)&&positions.every(p=>recent(quotes[p.symbol]));
  const riskBudget=valuationValid?assets*risk.maxLossPct/100:null;
  // Reserve a common 2 ATR adverse-move scenario across all held assets; no diversification credit.
  const existingRisk=positions.every(p=>daily(quotes[p.symbol])&&recent(quotes[p.symbol]))?positions.reduce((n,p)=>{const x=quotes[p.symbol];return n+p.shares*(Math.min(x.price,2*indicators(x,now).atr14Simple!)+x.price*0.002);},0):null;
  const remainingRisk=riskBudget!==null&&existingRisk!==null?Math.max(0,riskBudget-existingRisk):null;
  const held=positions.filter(p=>p.symbol==='TQQQ').reduce((n,p)=>n+p.shares,0);
  const excessPosition=valuationValid&&q?Math.max(0,held*q.price-assets*risk.maxPositionPct/100):null;
  const entry=recent(q)&&daily(q)?q.price:null;
  const stop=entry!==null&&usable(m?.atr14Simple)&&entry>2*m.atr14Simple?Math.floor((entry-2*m.atr14Simple)*100)/100:null;
  if(!valuationValid)reasons.push('账户估值或持仓报价不完整/超过20分钟');
  if(marketStatus!=='regular')reasons.push('非已确认的常规交易时段');
  if(!daily(q)||!daily(quotes.QQQ))reasons.push('完整日线或 ATR 不足/过旧');
  for (const symbol of ['TQQQ','QQQ']) if (!recent(quotes[symbol])) reasons.push(symbol+' 报价缺失或超出有效时间，需更新');
  const lots = input.lots;
  const priorClose = m?.recentCloses.at(-1)?.price ?? null;
  if (lots) {
    if (lots.pending || Math.abs(lots.positions.reduce((sum,p)=>sum+p.shares,0)-held)>1e-7) reasons.push('今日记录尚未生效或批次股数与持仓不一致');
    if (!usable(priorClose) || !session || !m?.asOf || Date.parse(m.asOf)>=Date.parse(session.start)) reasons.push('无法核对上一交易日收盘价');
  }
  if ((lots || risk.research) && session && [q,quotes.QQQ].some(x=>x && Date.parse(x.at)<Date.parse(session.start))) reasons.push('等待常规时段新报价');
  const tradeDataReady = reasons.length === 0 && existingRisk !== null;
  // Dual-sleeve sizing starts from common market/account checks. Do not
  // carry over legacy lot size, reserve, threshold or trend requirements.
  if (risk.research) return {
    version:4,tradeDataReady,action:'observe',horizonSessions:1,quoteAt:q?.at??'',dailyAt:m?.asOf??null,
    marketStatus,entry,stop,riskBudget,existingRisk,remainingRisk,maxShares:0,maxAmount:0,excessPosition,
    reasons,assumptions:[],
  };
  if(remainingRisk===null||remainingRisk<=0)reasons.push('新增风险额度不足或无法核实');
  if(excessPosition!==null&&excessPosition>0)reasons.push('TQQQ 仓位超过设置上限');
  if(stop===null)reasons.push('无法形成有效风险参考价');
  const cashRoom=valuationValid && q?Math.max(0,Math.min(cash!-risk.reserveCash,assets!*risk.maxPositionPct/100-held*q.price)):0;
  if(cashRoom<=0)reasons.push('现金或仓位买入额度为0');
  if (lots) {
    const rule = risk.staged ? STAGED_RULE : STANDARD_RULE;
    const count = lots.positions.length;
    const openingCount = lots.positions.filter(lot=>lot.eligible).length + lots.closedToday;
    const order = nextLot(rule, priorClose ?? 0, openingCount, assets ?? 0, (cash ?? 0)-lots.proceedsToday, risk.reserveCash);
    const slots = Math.max(0, MAX_LOTS-count-lots.closedToday);
    const availableCash = valuationValid ? Math.max(0, cash-lots.proceedsToday-order.reserve) : null;
    if (lots.boughtToday) reasons.push('本交易日已买入，下一交易日再评估');
    if (!slots) reasons.push('批次额度已用完，今日卖出释放的额度次日再用');
    if (availableCash===0) reasons.push('扣除现金保留额和今日卖出款后暂无可用现金');
    if (!order.shares && !reasons.length) reasons.push('本批预算不足买入 1 整股');
    let shares = 0;
    if (!reasons.length && entry!==null && stop!==null && valuationValid && existingRisk!==null) {
      shares = cappedShares(order,{equity:assets,price:entry,held,stress:entry-stop,existingRisk,...risk});
      if (!shares) reasons.push('仓位或风险额度不足买入 1 整股');
    }
    const cycle = {
      priorClose, dip:order.dip, rebound:rule.rebound, fraction:rule.fraction, count, slots,
      reserve:valuationValid?order.reserve:null, availableCash, boughtToday:lots.boughtToday,
      limit:tradeDataReady && order.limit>0?order.limit:null, shares,
      reached:tradeDataReady && entry!==null && entry<=order.limit,
    };
    return {
      version:3,cycle,tradeDataReady,action:excessPosition!==null && excessPosition>0?'review_reduce':shares?'conditional_buy':'observe',
      horizonSessions:1,quoteAt:q?.at??'',dailyAt:m?.asOf??null,marketStatus,entry,stop,riskBudget,existingRisk,remainingRisk,
      maxShares:shares,maxAmount:shares*order.limit,excessPosition,reasons,
      assumptions:[
        '每个美股交易日最多新增一批，同时最多持有 10 批。单批按当前净值的 7% 封顶，保留净值 20% 和自设保留额中较高者。',
        '买价按上日收盘价下调，卖价按各批成交价上调 3%。当日新增批次和卖出回款均从下个交易日起参与滚动。',
        '每笔买入计一批，历史卖出按低成本优先估算。请与券商核对批次，账户盈亏沿用加权成本。',
        '以现价核对全账户 2ATR 压力、仓位与可买整股上限，预留 '+(BUFFER*100)+'% 交易摩擦。连续下跌或跳空可超出该压力估算。',
      ],
    };
  }
  // Keep the prior trend strategy reproducible for studies without ledger lots.
  const maxShares=reasons.length===0&&entry!==null&&stop!==null?Math.max(0,Math.floor(Math.min(cashRoom/(entry*1.002),remainingRisk!/(entry-stop+entry*0.002)))):0;
  if(maxShares===0&&reasons.length===0)reasons.push('额度不足买入1整股');
  const qm=quotes.QQQ?indicators(quotes.QQQ,now):null;
  const trend=[m,qm].every(x=>x&&usable(x.sma20)&&usable(x.sma50)&&x.recentCloses.at(-1)!.price>x.sma20&&x.sma20>x.sma50);
  if(!trend)reasons.push('最近完整日线尚未满足收盘价>SMA20>SMA50');
  const hasBuyPrice = pullbackPrice(m?.sma20 ?? null, entry, stop) !== null;
  if (maxShares > 0 && trend && !hasBuyPrice) reasons.push('有新增额度，但20日均线未形成有效回踩参考价');
  return {version:2,tradeDataReady,action:excessPosition!==null&&excessPosition>0?'review_reduce':maxShares>0&&trend&&hasBuyPrice?'conditional_buy':'observe',horizonSessions:3,quoteAt:q?.at??'',dailyAt:m?.asOf??null,marketStatus,entry,stop,riskBudget,existingRisk,remainingRisk,maxShares:trend?maxShares:0,maxAmount:trend?maxShares*(entry??0):0,excessPosition,reasons,
    assumptions:['风险测算采用2×简单ATR14，不代表已设置券商止损；跳空可能突破测算损失。','全账户持仓风险相加，不假设相关性可以抵消亏损。','按整股和0.2%交易摩擦缓冲估算；实际费用更高时须重新计算。','仅评估常规时段；参考价变化后重新分析。','趋势过滤与3日观察规则仅供筛选，本地价格回测未通过盈利验证，不能作为买入信号。']};
}
