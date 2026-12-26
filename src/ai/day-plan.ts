import { dayOrders, type DayOrder } from './day-orders';
import { tradingSession } from './market-session';
import type { ResearchPlan } from './research-plan';
import type { RiskSettings, StrategyAdvice } from './types';

type Identity = { accountRef?:string; intraday?:import('./intraday').IntradayReport; dataSource?:'schwab'; id:string; portfolioFingerprint:string; quoteAt:string; expiresAt:string };
export interface DayPlan extends Identity {
  day:string; asOf:string; risk:RiskSettings; quote:number|null;
  verdict?:StrategyAdvice['verdict'];
  orders:DayOrder[]; reserved:number; reason?:string; blocked:boolean;
}
export type OrderMark = 'placed'|'partial'|'filled'|'canceled';
export type Marked = { order:DayOrder; mark:OrderMark };
export type Checklist = { plan:DayPlan; marked:Record<string,Marked> };

// Only the server prepares tickets, after any AI deferral has reduced the sizing.
export function createDayPlan(now:number, identity:Identity, research:ResearchPlan, risk:RiskSettings,
  verdict?:StrategyAdvice['verdict']):DayPlan | undefined {
  const session=tradingSession(now);
  if (now<Date.parse(session.start)) return;
  const orders=dayOrders(research).filter(o=>o.side==='sell' || !verdict || verdict==='consider');
  const reserved=orders.some(o=>o.side==='buy')?research.reserved:0;
  return {...identity,day:session.day,asOf:new Date(now).toISOString(),risk,quote:research.quote,
    verdict,orders,reserved,reason:research.reasons[0],blocked:research.status==='blocked'};
}

export function sameRisk(a:RiskSettings,b:RiskSettings) {
  return a.maxPositionPct===b.maxPositionPct && a.maxLossPct===b.maxLossPct && a.reserveCash===b.reserveCash;
}

// Keep user-recorded tickets even if the next quote, AI verdict or ledger changes.
// A preview may be inspected alongside an AI plan, but must never silently undo it.
export function updateChecklist(previous:Checklist|null, next:DayPlan):Checklist {
  if (!previous || previous.plan.day<next.day) return {plan:next,marked:{}};
  const old=previous.plan;
  if (old.day>next.day || old.asOf>next.asOf || (old.verdict && !old.blocked && !next.verdict)) return previous;
  return {plan:next,marked:previous.marked};
}

export function matchOrders({plan,marked}:Checklist) {
  const tracked=Object.values(marked);
  const changed=tracked.filter(({mark})=>mark==='placed'||mark==='partial').some(({order})=>
    !plan.orders.some(o=>o.id===order.id && o.shares===order.shares && JSON.stringify(o.allocations)===JSON.stringify(order.allocations)));
  const pending=plan.orders.filter(o=>!marked[o.id]);
  return {tracked,changed,pending};
}
