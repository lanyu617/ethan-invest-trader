import { useMemo } from 'react';
import { book } from '../../portfolio';
import { beijingTime, formatters } from '../../lib/format';
import { Intro, Metric } from '../ui';
import { LegacyNotice, TradeActions, type PortfolioProps } from './shared';
export function Transactions({ state, market, onAction }: PortfolioProps) {
  const entries = state.ledger ?? []; const { usd, qty } = formatters(state.preferences.mask);
  const b = useMemo(() => book(state.ledger ?? [], market ?? { price: 0, at: '', source: '', marks: [], splits: state.ledgerSplits ?? [] }), [state.ledger, state.ledgerSplits, market]);
  return <><Intro english="TRANSACTIONS">成交记录</Intro><LegacyNotice state={state}/><TradeActions onAction={onAction}/>
    <div className="review-metrics"><Metric label="持仓数量" value={`${qty(b.shares)} 股`}/><Metric label="平均成本" value={usd(b.average)}/></div>
    <div className="section-heading"><h2>{entries.length} 条记录</h2><button className="text-button" data-action="export" onClick={() => onAction('export')}>导出备份</button></div>
    <div className="card">{entries.length ? [...entries].reverse().map(t => <article className="trade-row" key={t.id}>
      <div className="between"><strong>{{ buy: '买入', sell: '卖出', dividend: '分红', split: '拆股' }[t.kind]}</strong><time dateTime={t.at}>{beijingTime(t.at)}</time></div>
      <p>{t.kind === 'dividend' ? usd(t.price - t.fee) : t.kind === 'split' ? `${qty(t.shares)} → ${qty(t.price)}` : `${qty(t.shares)} 股 × ${usd(t.price)}`} <span className="muted">{t.fee ? `/ 费用 ${usd(t.fee)}` : ''}</span></p>
      {t.note && <p className="small">{t.note}</p>}<div className="trade-actions"><button className="text-button" data-action={`ledger-edit:${t.id}`} onClick={() => onAction(`ledger-edit:${t.id}`)}>编辑</button><button className="text-button negative" data-action={`ledger-delete:${t.id}`} onClick={() => onAction(`ledger-delete:${t.id}`)}>删除</button></div>
    </article>) : <div className="empty"><h3>从第一笔买入开始</h3><p>填写成交价、数量和北京时间，持仓与收益自动更新。</p></div>}</div></>;
}
