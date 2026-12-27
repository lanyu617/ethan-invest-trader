import {validateEntries, book, validSymbol, type Entry, type Mark} from './portfolio';
import { parseAlerts, type AlertRules } from './lib/alert-rules';
import { parseWatch, type WatchSettings } from './lib/watch-alerts';
/** Legacy snapshot compatibility and authenticated portfolio state. */
export type Mode = 'demo' | 'manual';
export type OrderStatus = 'none' | 'yes' | 'unknown';
export interface Account {
  shares: number;
  avgCost: number | null;
  cashTotal: number | null;
  settledCash: number | null;
  costSource: 'fills' | 'broker' | 'unknown';
  orders: OrderStatus;
  orderNote: string;
  anchorPrice: number | null;
  filledTranches: number | null;
  firstBuyDate: string;
  verifiedAt: string | null;
  updatedAt: string;
  source: 'confirmed' | 'calculated';
}
export interface Strategy {
  version: number; lookbackDays: number; entryDipPct: number;
  tranches: number; spacingPct: number; takeProfitPct: number;
  budget: number; reserve: number;
}
export interface TradeInput {
  id: string; side: 'buy' | 'sell'; shares: number; price: number;
  fee: number | null; at: string; tranche: number | null; note: string;
}
export interface TradeRecord extends TradeInput {
  recordedAt: string; realized: number | null; feeUnknown: boolean;
  warning: string; before: Account; after: Account;
}
export interface AuditEvent { id: string; type: string; at: string; description: string }
export interface AppState {
  ledger?: Entry[];
  valuationMarks?: Mark[];
  ledgerSplits?: {at:string;ratio:number;symbol?:string}[];
  schema: 1 | 2; mode: Mode; account: Account | null;
  strategy: Strategy; trades: TradeRecord[]; events: AuditEvent[];
  preferences: { mask: boolean; quiet: boolean; alerts?: AlertRules; watch?: WatchSettings };
  reviewNote?: string;
}
export const DEFAULT_STRATEGY: Strategy = {
  version: 1, lookbackDays: 20, entryDipPct: 5, tranches: 5,
  spacingPct: 5, takeProfitPct: 4, budget: 5000, reserve: 2000,
};
export function freshState(): AppState {
  return { schema: 1, mode: 'manual', account: null, ledger:[],
    strategy: {...DEFAULT_STRATEGY}, trades: [], events: [],
    preferences: {mask: false, quiet: false} };
}
export function finiteNumber(x: unknown, min=0, max=1e9): x is number {
  return typeof x === 'number' && Number.isFinite(x) && x >= min && x <= max;
}
export function validDate(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && Number.isFinite(Date.parse(value));
}
export function validateAccount(a: Account): string | null {
  if (!a || typeof a !== 'object') return '账户记录格式不正确。';
  if (!finiteNumber(a.shares,0,1e7)) return '持仓股数必须是非负有效数字。';
  for (const key of ['avgCost','cashTotal','settledCash','anchorPrice'] as const) {
    if (a[key] !== null && !finiteNumber(a[key])) return '价格与现金必须是非负有效数字，未知请留空。';
  }
  if (a.shares > 0 && a.avgCost !== null && a.avgCost <= 0) return '持仓大于零时，平均成本需要大于零，或留空表示未知。';
  if (a.anchorPrice !== null && a.anchorPrice <= 0) return '首次买入锚点需要大于零，未知请留空。';
  if (a.cashTotal === null && a.settledCash !== null) return '请先填写现金总额，或把已结算金额也留空。';
  if (a.cashTotal !== null && a.settledCash !== null && a.settledCash > a.cashTotal + 0.001) return '已结算可用现金不能大于现金总额，两者不相加。';
  if (!['none','yes','unknown'].includes(a.orders)) return '请确认挂单状态。';
  if (!['fills','broker','unknown'].includes(a.costSource)) return '成本来源无效。';
  if (typeof a.orderNote !== 'string' || a.orderNote.length > 1000) return '挂单备注最多 1,000 字。';
  if (a.filledTranches !== null && (!Number.isInteger(a.filledTranches) || !finiteNumber(a.filledTranches,0,20))) return '已执行档位应为 0 至 20 的整数，未知请留空。';
  if (!['confirmed','calculated'].includes(a.source) || !validDate(a.updatedAt)) return '账户状态时间无效。';
  if (a.verifiedAt !== null && !validDate(a.verifiedAt)) return '账户核实时间无效。';
  if (typeof a.firstBuyDate !== 'string' || (a.firstBuyDate !== '' && !/^\d{4}-\d{2}-\d{2}$/.test(a.firstBuyDate))) return '首次买入日期格式不正确。';
  return null;
}
export function validateStrategy(s: Strategy): string | null {
  if (!s || typeof s !== 'object') return '策略格式不正确。';
  if (!Number.isInteger(s.version) || s.version < 1) return '策略版本无效。';
  if (!Number.isInteger(s.lookbackDays) || !finiteNumber(s.lookbackDays,2,252)) return '观察窗口应为 2 至 252 个交易日。';
  if (!Number.isInteger(s.tranches) || !finiteNumber(s.tranches,1,20)) return '买入档数应为 1 至 20。';
  if (!finiteNumber(s.entryDipPct,0.1,90) || !finiteNumber(s.spacingPct,0.1,50) || !finiteNumber(s.takeProfitPct,0.1,100)) return '请输入有效的回撤、补仓间距和止盈比例。';
  if ((s.tranches - 1) * s.spacingPct >= 100) return '最后一档价格必须大于零，请减少档数或间距。';
  if (!finiteNumber(s.budget,1,1e9) || !finiteNumber(s.reserve,0,1e9)) return '请输入有效的本轮预算和保留现金。';
  return null;
}
export function decodeState(text: string): AppState {
  if (text.length>5_000_000) throw new Error('文件过大，最多支持 5 MB 的本机备份。');
  const x = JSON.parse(text) as AppState;
  if (!x || ![1,2].includes(x.schema) || !['demo','manual'].includes(x.mode)) throw new Error('不是兼容的 ETHAN INVEST TRADER 备份。');
  if (x.account!==null) { const err=validateAccount(x.account); if(err) throw new Error(err); }
  const err=validateStrategy(x.strategy); if(err) throw new Error(err);
  if (!Array.isArray(x.trades) || x.trades.length>10000 || !Array.isArray(x.events) || x.events.length>20000) throw new Error('备份记录格式或数量异常。');
  const ids=new Set<string>();
  for (const t of x.trades) {
    if (!t || typeof t.id!=='string' || ids.has(t.id) || !['buy','sell'].includes(t.side) || !finiteNumber(t.shares,0.000001,1e7) || !finiteNumber(t.price,0.000001,1e7) || (t.fee!==null&&!finiteNumber(t.fee)) || (t.realized!==null&&!finiteNumber(t.realized,-1e12,1e12)) || !validDate(t.at) || !validDate(t.recordedAt) || typeof t.note!=='string' || t.note.length>1000 || typeof t.warning!=='string' || t.warning.length>3000 || typeof t.feeUnknown!=='boolean' || validateAccount(t.before) || validateAccount(t.after)) throw new Error('备份中的成交记录不完整或重复。');
    ids.add(t.id);
  }
  for (const e of x.events) {
    if(!e || typeof e.id!=='string' || typeof e.type!=='string' || !validDate(e.at) || typeof e.description!=='string' || e.description.length>4000) throw new Error('备份中的事件记录无效。');
  }
  if(!x.preferences || typeof x.preferences.mask!=='boolean' || typeof x.preferences.quiet!=='boolean') throw new Error('备份偏好设置无效。');
  if (x.preferences.alerts !== undefined) x.preferences.alerts = parseAlerts(x.preferences.alerts);
  if (x.preferences.watch !== undefined) x.preferences.watch = parseWatch(x.preferences.watch);
  if(x.reviewNote!==undefined&&(typeof x.reviewNote!=='string'||x.reviewNote.length>20000))throw new Error('复盘笔记最多 20,000 字。');
  if(x.ledgerSplits!==undefined&&(!Array.isArray(x.ledgerSplits)||x.ledgerSplits.length>1000||x.ledgerSplits.some(s=>!s||!validDate(s.at)||!finiteNumber(s.ratio,0.000001,1e6)||(s.symbol!==undefined&&!validSymbol(s.symbol)))))throw new Error('拆股事件格式无效。');
  if(x.valuationMarks!==undefined&&(!Array.isArray(x.valuationMarks)||x.valuationMarks.length>10000||x.valuationMarks.some(m=>!m||!validDate(m.at)||Date.parse(m.at)>Date.now()+60000||!finiteNumber(m.price,0.000001,1e9)||(m.symbol!==undefined&&!validSymbol(m.symbol)))))throw new Error('估值记录无效。');
  if(x.ledger!==undefined)book(validateEntries(x.ledger),{price:0,at:'',source:'',marks:[],splits:x.ledgerSplits??[]});
  // Whitelist top-level fields, discard unrelated imported fields.
  return {schema:x.schema===2||x.ledger?.some(e=>e.symbol||e.amount!==undefined||e.tradeDate)?2:1,mode:'manual',account:x.account,strategy:x.strategy,trades:x.trades,events:x.events,preferences:x.preferences,...(x.valuationMarks===undefined?{}:{valuationMarks:x.valuationMarks}),...(x.ledgerSplits===undefined?{}:{ledgerSplits:x.ledgerSplits}),...(x.ledger===undefined?{}:{ledger:validateEntries(x.ledger)}),...(x.reviewNote===undefined?{}:{reviewNote:x.reviewNote})};
}
