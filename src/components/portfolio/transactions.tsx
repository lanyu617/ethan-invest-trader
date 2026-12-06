import { useMemo } from 'react';
import { value, isCash, symbolOf } from '../../portfolio';
import { beijingTime, formatters } from '../../lib/format';
import { Intro, Metric } from '../ui';
import { LegacyNotice, TradeActions, type PortfolioProps } from './shared';
export function Transactions({ state, market, onAction }: PortfolioProps) {
  const entries = state.ledger ?? []; const { usd, qty } = formatters(state.preferences.mask);
  const b = useMemo(() => value(state.ledger ?? [], market ?? { price: 0, at: '', source: '', marks: [], splits: state.ledgerSplits ?? [] },market?{price:market.price,at:market.at}:null), [state.ledger, state.ledgerSplits, market]);
  return <><Intro english="TRANSACTIONS">交易与现金</Intro><LegacyNotice state={state}/><TradeActions onAction={onAction}/>
    {b.positions.filter(p=>p.shares>0).map(p=><section className="card" key={p.symbol}><div className="between"><h2>{p.symbol}</h2><span>{qty(p.shares)} 股</span></div><div className="info-row"><span>平均成本</span><span>{usd(p.average)}</span></div><div className="info-row"><span>持仓市值</span><span>{usd(p.marketValue)}</span></div><div className="info-row"><span>持有收益</span><span>{usd(p.unrealized)}</span></div>{p.marketValue===null&&<p className="small">行情缺失，请刷新或手动估值。</p>}</section>)}
    <div className="review-metrics"><Metric label="现金余额" value={usd(b.cash)} note={b.cash===null ? '待补录现金存入' : b.cash<0 ? '余额为负，请核对历史入金' : undefined}/><Metric label="累计净入金" value={usd(b.deposits-b.withdrawals)}/></div>
    <div className="section-heading"><h2>{entries.length} 条记录</h2><button className="text-button" data-action="export" onClick={() => onAction('export')}>导出备份</button></div>
    <div className="card">{entries.length ? [...entries].reverse().map(t => <article className="trade-row" key={t.id}>
      <div className="between"><strong>{!isCash(t.kind)&&`${symbolOf(t)} · `}{{ buy: '买入', sell: '卖出', dividend: '分红', split: '拆股', cash: '现金存入', 'cash-out': '现金取出' }[t.kind]}</strong><time dateTime={t.tradeDate??t.at}>{t.tradeDate?`${t.tradeDate} · 美东日期`:beijingTime(t.at)}</time></div>
      <p>{isCash(t.kind) ? `${t.kind==='cash' ? '+' : '−'}${usd(t.price)}` : t.kind === 'dividend' ? usd(t.price - t.fee) : t.kind === 'split' ? `${qty(t.shares)} → ${qty(t.price)}` : `${qty(t.shares)} 股 × ${usd(t.price)}`} <span className="muted">{t.fee ? `/ 费用 ${usd(t.fee)}` : ''}</span></p>
      {t.note && <p className="small">{t.note}</p>}<div className="trade-actions"><button className="text-button" data-action={`ledger-edit:${t.id}`} onClick={() => onAction(`ledger-edit:${t.id}`)}>编辑</button><button className="text-button negative" data-action={`ledger-delete:${t.id}`} onClick={() => onAction(`ledger-delete:${t.id}`)}>删除</button></div>
    </article>) : <div className="empty"><h3>从一笔现金存入开始</h3><p>录入初始资金，再记录买卖。</p></div>}</div></>;
}
