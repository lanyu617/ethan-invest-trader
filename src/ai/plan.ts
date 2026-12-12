import type { Market } from '../portfolio';
import type { RiskSettings } from './types';
import { indicators } from './metrics';

export interface RiskPlan {
  version: 2; action: 'observe' | 'review_reduce' | 'conditional_buy';
  horizonSessions: number; quoteAt: string; dailyAt: string | null;
  marketStatus: 'regular' | 'outside_regular' | 'unknown';
  tradeDataReady: boolean;
  entry: number | null; stop: number | null; riskBudget: number | null;
  existingRisk: number | null; remainingRisk: number | null; maxShares: number; maxAmount: number;
  excessPosition: number | null; reasons: string[]; assumptions: string[];
}
export const ACTION_LABELS = { observe:'暂不新增 · 评估持有与退出',review_reduce:'核对自设仓位上限',conditional_buy:'可评估条件式买入' };
export function riskPlan(input: { cash: number | null; assets: number | null; positions: {symbol:string;shares:number}[]; quotes:Record<string,Market>; risk:RiskSettings }, now=Date.now()):RiskPlan {
  const {cash,assets,positions,quotes,risk}=input;const q=quotes.TQQQ;const m=q?indicators(q,now):null;
  const usable=(v:number|null|undefined):v is number=>typeof v==='number'&&Number.isFinite(v)&&v>0;
  const recent=(v:Market|undefined)=>!!v&&usable(v.price)&&Number.isFinite(Date.parse(v.at))&&now-Date.parse(v.at)>=-60000&&now-Date.parse(v.at)<=20*60000;
  const daily=(v:Market|undefined)=>{if(!v)return false;const x=indicators(v,now);return x.asOf!==null&&now-Date.parse(x.asOf)<=4*86400000&&usable(x.atr14Simple);};
  const session=q?.session;
  const marketStatus:RiskPlan['marketStatus']=!session?'unknown':now>=Date.parse(session.start)&&now<Date.parse(session.end)?'regular':'outside_regular';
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
  if(!recent(q)||!recent(quotes.QQQ))reasons.push('TQQQ/QQQ 报价需更新');
  const tradeDataReady = reasons.length === 0 && existingRisk !== null;
  if(remainingRisk===null||remainingRisk<=0)reasons.push('新增风险额度不足或无法核实');
  if(excessPosition!==null&&excessPosition>0)reasons.push('TQQQ 仓位超过设置上限');
  if(stop===null)reasons.push('无法形成有效风险参考价');
  const cashRoom=valuationValid?Math.max(0,Math.min(cash!-risk.reserveCash,assets!*risk.maxPositionPct/100-held*q.price)):0;
  if(cashRoom<=0)reasons.push('现金或仓位买入额度为0');
  const maxShares=reasons.length===0&&entry!==null&&stop!==null?Math.max(0,Math.floor(Math.min(cashRoom/(entry*1.002),remainingRisk!/(entry-stop+entry*0.002)))):0;
  if(maxShares===0&&reasons.length===0)reasons.push('额度不足买入1整股');
  const qm=quotes.QQQ?indicators(quotes.QQQ,now):null;
  const trend=[m,qm].every(x=>x&&usable(x.sma20)&&usable(x.sma50)&&x.recentCloses.at(-1)!.price>x.sma20&&x.sma20>x.sma50);
  if(!trend)reasons.push('最近完整日线尚未满足收盘价>SMA20>SMA50');
  return {version:2,tradeDataReady,action:excessPosition!==null&&excessPosition>0?'review_reduce':maxShares>0&&trend?'conditional_buy':'observe',horizonSessions:3,quoteAt:q?.at??'',dailyAt:m?.asOf??null,marketStatus,entry,stop,riskBudget,existingRisk,remainingRisk,maxShares:trend?maxShares:0,maxAmount:trend?maxShares*(entry??0):0,excessPosition,reasons,
    assumptions:['风险测算采用2×简单ATR14，不代表已设置券商止损；跳空可能突破测算损失。','全账户持仓风险相加，不假设相关性可以抵消亏损。','按整股和0.2%交易摩擦缓冲估算；实际费用更高时须重新计算。','仅评估常规时段；参考价变化后重新分析。','趋势过滤与3日观察规则仅供筛选，本地价格回测未通过盈利验证，不能作为买入信号。']};
}
