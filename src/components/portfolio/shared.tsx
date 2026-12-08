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
// 收益口径：移动加权平均成本，含已录入费用。累计收益为已实现收益、净分红、持仓浮盈亏之和。
// 累计收益率以历次买入总支出为分母；区间收益率以期初持仓市值加区间买入支出为分母。
// 最高值来自已有日末估值与最新报价；日线按北京时间归档，手动拆股优先于行情拆股。
