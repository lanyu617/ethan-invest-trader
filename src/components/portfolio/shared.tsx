import type { AppState } from '../../core';
import type { Market } from '../../portfolio';
import { beijingTime, formatters } from '../../lib/format';
import { Button } from '../ui';
export interface PortfolioProps { state: AppState; market: Market | null; onAction: (action: string) => void }
export function TradeActions({ onAction }: Pick<PortfolioProps, 'onAction'>) {
  return <div className="actions mb16"><Button action="record-trade" onClick={() => onAction('record-trade')}>＋ 录入记录</Button><Button kind="secondary" action="analysis" onClick={() => onAction('analysis')}>AI 分析</Button></div>;
}
export function LegacyNotice({ state }: { state: AppState }) { return state.ledger === undefined && (state.account || state.trades.length) ? <div className="notice">旧版快照已保留。请补录完整成交后使用新账本收益。</div> : null; }
export function Quote({ market, masked, error, refreshing, onAction }: { market: Market | null; masked: boolean; error: string; refreshing: boolean; onAction: (action: string) => void }) {
  return <div className="quote-strip"><div><strong>TQQQ <span className="num">{formatters(masked).usd(market&&market.price>0?market.price:null)}</span></strong><small>{market?.at ? `${beijingTime(market.at)} · ${market.source}` : error || '正在获取行情…'}</small></div><button type="button" className="text-button" disabled={refreshing} data-action="market-refresh" onClick={() => onAction('market-refresh')}>{refreshing ? '刷新中' : '刷新'}</button><button type="button" className="text-button" data-action="manual-price" onClick={() => onAction('manual-price')}>手动估值</button></div>;
}
export function Methodology() {
  return <details><summary>收益计算口径</summary><p className="small">移动加权平均成本，含已录入费用。累计收益＝已实现收益＋净分红＋持仓浮盈亏。累计收益率＝累计收益÷历次买入总支出（含重复投入），不代表年化或资金加权收益率。区间收益率＝区间收益÷（期初持仓市值＋区间买入支出）。最高值按已获取的日末估值及最新报价统计，不含盘中高点。分红填税前总额与税费；日线按北京时间收盘日归档。拆股由行情事件处理，手动拆股优先。</p></details>;
}
