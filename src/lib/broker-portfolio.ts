import { accountRisk } from './account-risk';
import type { AppState } from '../core';
import type { Market } from '../portfolio';
import type { LivePrice, Snapshot } from '../server/schwab-client';
import type { SchwabView } from '../server/schwab';
import { tradingSession } from '../ai/market-session';

export type BrokerAccount = Snapshot['accounts'][number];
export type Prices = Record<string, LivePrice>;

export function withQuote(history: Market | null, price: LivePrice | undefined, now = Date.now()): Market | null {
  if (!price) return history;
  const session = tradingSession(now);
  const active = Date.parse(session.start) <= now && now < Date.parse(session.end);
  const fresh = now - Date.parse(price.at) <= 120000 && Date.parse(price.at) >= Date.parse(session.start);
  return {
    ...(history ?? { marks: [], splits: [] }), price: price.price, at: price.at,
    source: !price.realtime ? '嘉信延迟' : !active ? '嘉信休市 / 盘外' : fresh ? '嘉信实时' : '嘉信旧报价',
    session: active && Date.parse(price.at) >= Date.parse(session.start) ? session : history?.session,
  };
}

export function applyPrices(history: Market | null, prices: Prices, failed = false) {
  if(!history&&!Object.keys(prices).length)return null;
  const root = withQuote(history, prices.TQQQ)??{price:0,at:'',marks:[],splits:[],source:'TQQQ 行情暂不可用'};
  const assets = { ...history?.assets };
  for (const [symbol, quote] of Object.entries(prices)) {
    if (symbol !== 'TQQQ') assets[symbol] = withQuote(assets[symbol] ?? null, quote)!;
  }
  return { ...root, assets, source: failed && root.source === '嘉信实时' ? '嘉信旧报价' : root.source };
}

// Use a transient view, never merge imported rows with overlapping broker activity.
export function brokerPortfolio(state: AppState, view: SchwabView | undefined, now = Date.now()) {
  const snap = view?.snapshot;
  const account = snap?.accounts.length === 1 ? snap.accounts[0] : undefined;
  const mismatch = !account ? (snap ? '授权了多个账户，请只选择一个账户用于收益分析' : '等待嘉信账户同步')
    : !account.history ? '等待嘉信历史流水同步' : account.mismatch;
  const reason = mismatch || view?.warning || (view?.status !== 'connected' ? '请重新授权嘉信' :
    snap && now - snap.at > 12 * 60000 ? '嘉信账户数据已过期' : null);
  const {stops,available}=accountRisk(account,view?.limits);
  const block = reason || stops[0] || (account?.orderLimitReached ? '未完成订单查询可能不完整' :
    account?.orders.length ? '嘉信已有未完成订单，请先核对余单，暂停生成新委托' :
    available === null ? '无法核实嘉信可交易现金' : null);
  const projected = {
    ...state, ledger: mismatch ? [] : account!.history.entries, ledgerSplits: [], valuationMarks: [],
    brokerStamp: JSON.stringify([account?.id, account?.cash, available, account?.orders, block, view?.limits]),
  };
  return { state: projected, account, available, reason, block, mismatch };
}
