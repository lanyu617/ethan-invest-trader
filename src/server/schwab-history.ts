import { createHmac } from 'node:crypto';
import { book, validSymbol, type Entry } from '../portfolio';
import { newYorkDay } from '../ai/market-clock.mjs';
import { newYorkDayAnchor } from '../lib/format';

export const activityTypes = 'TRADE,RECEIVE_AND_DELIVER,DIVIDEND_OR_INTEREST,ACH_RECEIPT,ACH_DISBURSEMENT,CASH_RECEIPT,CASH_DISBURSEMENT,ELECTRONIC_FUND,WIRE_OUT,WIRE_IN,JOURNAL,MEMORANDUM,MARGIN_CALL,MONEY_MARKET,SMA_ADJUSTMENT';
type Activity = {
  activityId?: unknown; time?: unknown; tradeDate?: unknown; type?: unknown; status?: unknown;
  netAmount?: unknown; transferItems?: unknown; subAccount?: unknown; description?:unknown;
};
type Item = { instrument?: { assetType?: string; type?: string; symbol?: string }; amount?: number; price?: number; feeType?: string };
export type ActivityIssue={day?:string;symbol?:string;reason:string};
export interface BrokerHistory { entries: Entry[]; incomplete: boolean; since: number; issues?:ActivityIssue[] }

// Only use explicit descriptions, and never persist the raw broker text.
export function incomeCategory(type:unknown,description:unknown,amount:number){
  const text=typeof description==='string'?description:'';
  if(amount<0 && /\b(?:MARGIN (?:LOAN )?INT(?:EREST)?|MARGIN DEBIT INTEREST)\b/i.test(text))return '融资利息';
  if(type==='JOURNAL')return '嘉信现金调账';
  const dividend=/\bDIV(?:IDEND)?S?\b/i.test(text);
  const interest=/\bINTEREST\b/i.test(text);
  return dividend===interest?'分红或利息':dividend?'分红':'利息';
}
const transfers = new Set(['ACH_RECEIPT','ACH_DISBURSEMENT','CASH_RECEIPT','CASH_DISBURSEMENT','ELECTRONIC_FUND','WIRE_IN','WIRE_OUT']);

// Rebuild the broker window independently of imported transactions. Preserve earlier verified history.
export function activityBook(rows: Activity[], key: string, since: number, previous?: BrokerHistory): BrokerHistory {
  const entries = new Map<string, Entry>();
  for (const entry of previous?.entries ?? []) if (Date.parse(entry.at) < since) entries.set(entry.id, entry);
  let incomplete = false;
  const issues:ActivityIssue[]=[];
  const paired = new Set<Activity>();
  for (const r of rows) {
    if (r.type !== 'JOURNAL' || !r.netAmount || paired.has(r)) continue;
    const other = rows.find(o => o.type === 'JOURNAL' && o.status === 'VALID' && o.subAccount !== r.subAccount &&
      o.tradeDate === r.tradeDate && o.netAmount === -Number(r.netAmount) && !paired.has(o));
    if (other && r.status === 'VALID') { paired.add(r); paired.add(other); }
  }
  for (const r of rows) {
    if (paired.has(r) || r.status === 'CANCELED') continue;
    const net = r.netAmount;
    const stamp = String(r.time ?? r.tradeDate);
    const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(stamp) && Number.isFinite(Date.parse(stamp));
    const category=incomeCategory(r.type,r.description,Number(net));
    const marginDebit=r.type==='CASH_DISBURSEMENT' && category==='融资利息';
    const at = Date.parse(dateOnly ? newYorkDayAnchor(stamp,transfers.has(String(r.type))&&!marginDebit?0:16) : stamp);
    function flag(reason:string,symbol?:string){
      incomplete=true;
      if(issues.length<20)issues.push({reason,...(Number.isFinite(at)?{day:newYorkDay(at)}:{}),...(validSymbol(symbol)?{symbol}:{})});
    }
    if (r.status !== 'VALID' || typeof net !== 'number' || !Number.isFinite(net) || !Number.isFinite(at) ||
        !(Number.isSafeInteger(r.activityId) || (typeof r.activityId === 'string' && r.activityId))) {
      flag('流水状态或时间待确认');
      continue;
    }
    const id = 'api-' + createHmac('sha256', key).update('activity:' + r.activityId).digest('hex').slice(0, 24);
    const base = { id, at: new Date(at).toISOString(), shares: 0, fee: 0, price: Math.abs(net), note: '',
      ...(dateOnly?{tradeDate:stamp,datePrecision:'day' as const}:{}) };
    const items = Array.isArray(r.transferItems) ? r.transferItems as Item[] : [];
    const legs = items.filter(i => !i.feeType && i.instrument?.assetType !== 'CURRENCY');
    if (r.type === 'TRADE') {
      const leg = legs[0], symbol = leg?.instrument?.symbol;
      const security = leg?.instrument;
      const equity = security?.assetType === 'EQUITY' || (security?.assetType === 'COLLECTIVE_INVESTMENT' && security.type === 'EXCHANGE_TRADED_FUND');
      if (legs.length !== 1 || !equity || !validSymbol(symbol) ||
          !leg.amount || !Number.isFinite(leg.amount) || !leg.price || !(leg.price > 0) || net * leg.amount >= 0) {
        flag('成交标的、方向或数量待确认',symbol);
        continue;
      }
      const fee = -net - leg.amount * leg.price;
      if (fee < -.011) { flag('成交净额与费用不符',symbol); continue; }
      entries.set(id, { ...base, kind: leg.amount > 0 ? 'buy' : 'sell', symbol, price: leg.price,
        shares: Math.abs(leg.amount), amount: Math.abs(net), fee: Math.max(0, Math.round(fee * 100) / 100) });
    } else if (legs.length) {
      flag('证券变动待核实',legs[0]?.instrument?.symbol);
    } else if (transfers.has(String(r.type)) && net && !marginDebit) {
      entries.set(id, { ...base, kind: net > 0 ? 'cash' : 'cash-out' });
    } else if ((r.type === 'DIVIDEND_OR_INTEREST' || r.type === 'JOURNAL' || marginDebit) && net) {
      entries.set(id, { ...base, kind: 'income', price: net, note: category });
    } else if (net) flag('资金变动类型待确认');
  }
  const sorted = Array.from(entries.values()).sort((a,b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id));
  return { entries: sorted, incomplete, since: previous?.since ?? since,...(issues.length?{issues}:{}) };
}

type Position={
  symbol: string; long: number | null; short: number | null;
};
export interface BalanceDifference {
  symbol: string;
  recorded: number | null;
  broker: number | null;
  delta: number | null;
  short?:number;
}
export function reconciliation(history:BrokerHistory,cash:number|null,positions:Position[],now=Date.now()) {
  const differences:BalanceDifference[]=[];
  const result=(mismatch:string|null)=>({mismatch,differences});
  if (history.incomplete) return result('有尚未识别的嘉信流水');
  const today=newYorkDay(now);
  if (history.entries.some(e => newYorkDay(Date.parse(e.at)) > today)) return result('有尚未生效的流水');
  try {
    const b = book(history.entries);
    if (cash === null || b.cash === null || Math.abs(cash - b.cash) > .011)
      differences.push({symbol:'',recorded:b.cash,broker:cash,delta:cash===null||b.cash===null?null:cash-b.cash});
    const held = new Map(b.positions.map(p => [p.symbol, p.shares]));
    for (const p of positions) {
      const recorded=held.get(p.symbol)??0;
      if (p.long == null || p.short || Math.abs(recorded-p.long)>1e-6)
        differences.push({symbol:p.symbol,recorded,broker:p.long,delta:p.long===null?null:p.long-recorded,
          ...(p.short?{short:p.short}:{})});
      held.delete(p.symbol);
    }
    for(const [symbol,recorded] of held)if(Math.abs(recorded)>1e-6)
      differences.push({symbol,recorded,broker:0,delta:-recorded});
    return result(!differences.length?null:!differences[0].symbol?'嘉信流水和现金余额未对平':'嘉信流水和持仓未对平');
  } catch { return result('嘉信历史流水尚不完整'); }
}

export function reconcile(history: BrokerHistory, cash: number | null, positions: Position[]) {
  return reconciliation(history,cash,positions).mismatch;
}
