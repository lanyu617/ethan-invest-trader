import type { Market } from '../portfolio';
import type { RiskPlan } from './plan';
import type { RiskSettings } from './types';
import { indicators } from './metrics';
import { isTradingDay, type ResearchBook } from './research-book';
import { BUFFER, MAX_LOTS, nextLot, cappedShares } from './snowball';

type Limit = { price: number; shares: number };
type Ladder = { sleeve: number; center: number; budgetPct: number; orders: Limit[] };
export interface ResearchPlan {
  version: 4; status: 'normal' | 'paused' | 'resumed' | 'blocked'; asOf: string | null;
  quote: number | null; prior: number | null; sma30: number | null; qqqClose: number | null; vol: number | null;
  core: number; held: number; average: number | null; pending: number; available: number; reserved: number;
  buyShares: number; sellShares: number; reasons: string[]; notes: string[];
  orders: Ladder[];
  lots: {day:string;sleeve:number;shares:number;price:number;cost:number;peak:number|null;activation:number;stop:number|null;eligible:boolean;triggered:boolean}[];
}

const ny = new Intl.DateTimeFormat('sv-SE', {timeZone:'America/New_York'});
const cents = (x:number) => Math.floor(x*100+1e-8)/100;
function previousDay(day:string) {
  let time = Date.parse(day);
  do { time -= 86400000; } while (!isTradingDay(new Date(time).toISOString().slice(0,10)));
  return new Date(time).toISOString().slice(0,10);
}

// Replay the whole available QQQ series. A close in the 96–100% band
// cannot distinguish a paused account from an active one by itself.
export function qqqRegime(q: Market | undefined, now:number) {
  let status: ResearchPlan['status'] = 'blocked', sma30: number|null = null;
  const splits = (q?.splits ?? []).filter(s=>Date.parse(s.at)<=now);
  const rows = (q?.marks ?? []).filter(m=>m.price>0 && Date.parse(m.at)<=now)
    .sort((a,b)=>Date.parse(a.at)-Date.parse(b.at))
    .map(m=>({day:ny.format(Date.parse(m.at)),price:m.price/splits.reduce((n,s)=>Date.parse(s.at)>Date.parse(m.at)?n*s.ratio:n,1)}));
  for (let i=29;i<rows.length;i++) {
    sma30 = rows.slice(i-29,i+1).reduce((n,r)=>n+r.price,0)/30;
    if (rows[i].price < .96*sma30) status='paused';
    else if (rows[i].price > sma30) status=status==='paused'?'resumed':'normal';
    else if (status!=='paused') status='normal';
  }
  return {status,sma30,qqqClose:rows.at(-1)?.price??null,days:rows.slice(-30).map(r=>r.day)};
}

function distribute(prior:number, low:number, high:number, shares:number) {
  const levels: Limit[] = [];
  const count = low===high ? 1 : 5;
  let used = 0;
  for (let i=0; i<count; i++) {
    const price = cents(prior*(1-low-(high-low)*i/4));
    const qty = Math.round(shares*(i+1)/count)-used;
    if (price>0 && (qty || !shares)) {
      const last = levels.at(-1);
      if (last?.price===price) last.shares+=qty;
      else levels.push({price,shares:qty});
    }
    used+=qty;
  }
  return levels;
}

type Inputs = {
  availableCash?:number|null; book: ResearchBook; base: RiskPlan; risk: RiskSettings; assets: number|null; cash:number|null;
  average:number|null; held:number; quotes:Record<string,Market>;
};
export function researchPlan({book,base,risk,assets,cash,availableCash=cash,average,held,quotes}:Inputs, now=Date.now()): ResearchPlan {
  const q=quotes.TQQQ, m=indicators(q,now), trend=qqqRegime(quotes.QQQ,now);
  const asOf=m.asOf ? ny.format(Date.parse(m.asOf)) : null;
  const prior=m.recentCloses.at(-1)?.price??null;
  const vol=prior && m.atr14Simple ? m.atr14Simple/prior : null;
  const today=ny.format(now);
  const days=m.recentCloses.map(r=>ny.format(Date.parse(r.at)));
  const issues=[...book.issues], notes=[...book.notes];
  if (!base.tradeDataReady) issues.push(...base.reasons);
  if (!isTradingDay(today) || asOf!==previousDay(today)) issues.push('等待常规交易时段及上一交易日完整日线');
  if (!vol || days.length!==30 || trend.days.length!==30 || days.some((d,i)=>d!==trend.days[i] || (i && days[i-1]!==previousDay(d)))) {
    issues.push('TQQQ 与 QQQ 近期日线不足、缺失或日期不一致');
  }
  if (Math.abs(book.held-held)>1e-6 || (book.cash!==null && cash!==null && Math.abs(book.cash-cash)>.005)) issues.push('批次股数或现金与账户不一致，请核对账本');
  if (cash===null || !assets || assets<=0 || base.existingRisk===null) issues.push('需补全账户现金和估值');
  const status=issues.length?'blocked':trend.status;
  const ready=status!=='blocked';
  const reasons=[...new Set(issues)];
  if (trend.status==='paused') reasons.push('QQQ 已触发暂停，收盘重新高于 30 日均线后恢复新增');
  if (trend.status==='resumed') notes.push('恢复首日按前收观察，预算增加剩余额度的四分之一');
  if (book.boughtToday) reasons.push('今日已有买入记录，不重复生成整组买单，请核对余单');
  if (base.excessPosition && base.excessPosition>0) reasons.push('已超过自设仓位上限，请核对仓位');
  if (base.stop===null && ready) reasons.push('无法形成有效的风险参考价');
  const canBuy=ready && status!=='paused' && !reasons.length;
  const lots=book.lots.map(l=>({...l,triggered:ready && l.eligible && l.stop!==null && q.price<=l.stop && l.shares>=1}));
  const sellShares=lots.reduce((n,l)=>n+(l.triggered?Math.floor(l.shares):0),0);
  const funds=Math.max(0,Math.min(cash??0,availableCash??0)-risk.reserveCash);
  // Explicitly protect unfunded core cash. Never book a hypothetical purchase.
  const coreReserve=book.core>0?0:Math.min(funds,Math.max(0,(assets??0)*.1));
  if (coreReserve) notes.push('尚无底仓，单独留出 $'+coreReserve.toFixed(2)+' 供核对建仓，未计作持股');
  const available=cents(Math.max(0,funds-book.pending-coreReserve));
  const orders: Ladder[]=[];
  let reserved=0, buyShares=0;
  if (prior && vol && trend.status!=='blocked') {
    const v=Math.min(2,Math.max(.5,vol/.04)), b=Math.min(1,.7/v);
    const resume=trend.status==='resumed';
    const budgetPct=resume ? b+.25*(1-b) : b;
    const stress=prior-cents(prior-2*m.atr14Simple!);
    const gross=Math.max(0,(cash??0)-risk.reserveCash-coreReserve);
    const sizes=[7,7.25,7.5,7.75,8].map((dip,i)=>{
      const sleeve=i+1, center=resume?0:dip*v/100;
      const lo=resume?0:(dip-.125)*v/100, hi=resume?0:(dip+.125)*v/100;
      const positions=lots.filter(l=>l.sleeve===sleeve);
      const units=positions.reduce((s,l)=>s+l.shares,0);
      const balance=cash && cash>0 ? book.sleeveCash[i]*gross/cash : 0;
      const equity=balance+units*prior;
      const order=nextLot({dip:lo*100,widen:false,fraction:budgetPct*100,reserve:0,rebound:16},prior,positions.length,equity,balance,0);
      const last=cents(prior*(1-hi));
      const existingRisk=units*(Math.min(prior,2*m.atr14Simple!)+prior*BUFFER);
      const remaining=.30*(equity+units*(last-prior))-existingRisk;
      const qty=canBuy && last>0 && positions.length<MAX_LOTS ? Math.max(0,Math.min(
        cappedShares(order,{equity,price:prior,held:units,stress,existingRisk,maxPositionPct:100,maxLossPct:30}),
        Math.floor(remaining/(stress+order.limit*BUFFER)))) : 0;
      return {sleeve,center,lo,hi,qty,limit:order.limit,last};
    });
    // Size once for simultaneous fills. Account for adverse revaluation of
    // both existing and newly bought shares down to the lowest ladder price.
    const total=sizes.reduce((n,s)=>n+s.qty,0);
    const top=Math.max(...sizes.map(s=>s.limit)), bottom=Math.min(q.price,...sizes.map(s=>s.last));
    const nav=(assets??0)+held*(bottom-q.price);
    const room=Math.min((assets??0)*risk.maxPositionPct/100-held*q.price,nav*risk.maxPositionPct/100-held*bottom);
    const riskRoom=nav*risk.maxLossPct/100-(base.existingRisk??0);
    const cost=top*(1+BUFFER), adverse=Math.max(0,top-bottom)+top*BUFFER;
    const cap=total>0?Math.max(0,Math.min(total,Math.floor(available/cost),
      Math.floor(room/(cost+adverse*risk.maxPositionPct/100)),
      Math.floor(riskRoom/(stress+top*BUFFER+adverse*risk.maxLossPct/100)))):0;
    let cumulative=0;
    for (const s of sizes) {
      cumulative+=s.qty;
      const size=total?Math.round(cap*cumulative/total)-buyShares:0;
      const levels=distribute(prior,s.lo,s.hi,size);
      orders.push({sleeve:s.sleeve,center:s.center,budgetPct,orders:levels});
      buyShares+=size;
      reserved+=levels.reduce((n,l)=>n+l.price*l.shares*(1+BUFFER),0);
    }
    reserved=Math.max(0,Math.ceil(reserved*100-1e-8)/100);
    if (cap<total) notes.push('已按全账户交收、仓位和压力额度缩减整组买单');
  }
  if (!buyShares && !reasons.length) reasons.push('可用整股、批次或风险额度不足');
  return {version:4,status,asOf,quote:q.price,prior,sma30:trend.sma30,qqqClose:trend.qqqClose,vol,core:book.core,
    held,average,pending:book.pending,available,reserved,buyShares,sellShares,reasons,notes,orders,lots};
}

export function attachResearch(base:RiskPlan, r:ResearchPlan):RiskPlan {
  const {cycle: _cycle,...rest}=base;
  return {...rest,version:4,horizonSessions:1,tradeDataReady:r.status!=='blocked',
    action:base.excessPosition && base.excessPosition>0?'review_reduce':r.buyShares?'conditional_buy':'observe',
    reasons:r.reasons,maxShares:r.buyShares,maxAmount:r.reserved,
    assumptions:['仅用已交收资金，整组买单预留 0.2% 交易摩擦。操作前复核可用资金和未成交委托。','2 ATR 压力只限制新增，跳空与连续下跌可能超出估算。','底仓单列。按上一交易日及更早的完整日线更新峰值，买入日高点不计。']};
}
