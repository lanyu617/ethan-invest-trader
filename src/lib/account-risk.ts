import type { BrokerAccount } from './broker-portfolio';

export type Limits = { paused:boolean; cashFloor:number; minEquityPct:number };
export const defaults: Limits = { paused:false, cashFloor:0, minEquityPct:0 };

export function parseLimits(input:unknown): Limits | null {
  const v=input as Limits;
  if (!v || typeof v.paused!=='boolean' || !Number.isFinite(v.cashFloor) || v.cashFloor<0 ||
      v.cashFloor>1e9 || !Number.isFinite(v.minEquityPct) || v.minEquityPct<0 || v.minEquityPct>100) return null;
  return {paused:v.paused,cashFloor:v.cashFloor,minEquityPct:v.minEquityPct};
}

export function authorizationClock(authorized?:number, now=Date.now()) {
  if(!authorized || !Number.isFinite(authorized)) return null;
  const expected=authorized+7*86400000;
  const hours=Math.ceil((expected-now)/3600000);
  return {expected,hours,stage:hours<=0?'due':hours<=6?'soon':hours<=24?'day':null} as const;
}

export function accountRisk(a:BrokerAccount | undefined, limits=defaults) {
  const m=a?.monitor;
  const stops:string[]=[];
  if(limits.paused) stops.push('已手动暂停交易计划');
  if(a?.type==='MARGIN' && (!m || m.marginBalance==null || m.maintenanceCall==null || m.regTCall==null ||
     m.closingOnly==null || m.equityPct==null || m.excess==null)) stops.push('保证金风控字段不完整');
  if(m?.closingOnly) stops.push('嘉信限制仅可平仓');
  if(m && (m.inCall || [m.maintenanceCall,m.regTCall,m.dayCall,m.equityCall].some(v=>v!=null && v!==0)))
    stops.push('有保证金追缴信号，请核对嘉信账户');
  if((m && m.marginBalance!=null && m.marginBalance<0) || (a?.cash!=null && a.cash<0)) stops.push('余额为负，请核对融资负债');
  if(m && m.excess!=null && m.excess<0) stops.push('权益低于维持要求');
  if(a?.type==='MARGIN' && limits.minEquityPct && (m?.equityPct==null || m.equityPct<limits.minEquityPct))
    stops.push('权益比例未达到设定下限');
  if(m && (m.options.length || m.longValue || m.shortValue)) stops.push('存在期权敞口，股票策略暂停');
  if(a?.positions?.some(p=>p.short)) stops.push('存在空头持仓，请核对风险');
  const available=a?.cash==null || a.available==null?null:Math.max(0,Math.min(a.cash,a.available)-limits.cashFloor);
  return {stops,available};
}
