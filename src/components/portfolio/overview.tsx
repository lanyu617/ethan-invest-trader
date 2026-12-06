import { useMemo } from 'react';
import { history, periods, value, symbolOf } from '../../portfolio';
import { formatters } from '../../lib/format';
import { Intro, Metric } from '../ui';
import { LegacyNotice, Methodology, TradeActions, type PortfolioProps } from './shared';
export function Overview({ state, market, onAction, quote }: PortfolioProps & { quote: React.ReactNode }) {
  const { usd, pct, qty } = formatters(state.preferences.mask);
  const stats = useMemo(() => {
    const entries = state.ledger ?? [];
    const valuation = market ?? { price: 0, at: new Date().toISOString(), source: '', marks: [], splits: state.ledgerSplits ?? [] };
    const current = value(entries, valuation, market ? { at: market.at, price: market.price } : null);
    const points = history(entries, market); const latest = entries.filter(t => t.kind === 'buy' || t.kind === 'sell').at(-1);
    const before = latest ? value(entries.slice(0, entries.findIndex(t => t.id === latest.id)), valuation, { at: latest.at, price: latest.price,symbol:symbolOf(latest) }, Date.parse(latest.at)) : null;
    const totals = points.flatMap(p => p.total === null ? [] : [p.total]); const rates = points.flatMap(p => p.rate === null ? [] : [p.rate]);
    return { current, before, top: totals.length ? Math.max(...totals) : null, topRate: rates.length ? Math.max(...rates) : null, today: points.at(-1), daily: periods(points, 'day', entries).at(-1) };
  }, [state.ledger, state.ledgerSplits, market]);
  const b = stats.current;
  return <><Intro english="MY PORTFOLIO">投资总览</Intro><LegacyNotice state={state}/>{quote}
    <section className="profit-hero" aria-label="账户概况">
      <small>当前账户金额</small><div className="value-big num">{usd(b.totalAssets)}</div>
      <span>{b.cash===null ? '待补录现金存入' : b.marketValue===null ? '等待持仓估值' : '现金＋持仓市值 · USD'}</span>
      <div className="account-returns">
        <div><small>持有收益</small><strong className={`num ${b.unrealized!==null&&b.unrealized<0 ? 'negative' : 'positive'}`}>{usd(b.unrealized)}</strong><small>收益率 {pct(b.unrealized!==null&&b.cost>0 ? b.unrealized/b.cost*100 : null)}</small></div>
        <div><small>累计收益</small><strong className={`num ${b.total!==null&&b.total<0 ? 'negative' : 'positive'}`}>{usd(b.total)}</strong><small>收益率 {pct(b.rate)}</small></div>
      </div>
    </section><TradeActions onAction={onAction}/>
    <div className="review-metrics">
      <Metric label="现金余额" value={usd(b.cash)} note={b.cash===null ? '待补录现金存入' : b.cash<0 ? '余额为负，请核对历史入金' : undefined}/><Metric label="持仓市值" value={usd(b.marketValue)}/>
      <Metric label="最新估值日收益" value={usd(stats.daily?.complete ? stats.daily.pnl : null)} note={stats.today?.day ?? '待行情'}/><Metric label="已实现收益" value={usd(b.realized)}/>
      <Metric label="持仓成本总额" value={usd(b.cost)}/><Metric label="持仓证券" value={`${qty(b.positions.filter(p=>p.shares>0).length)} 只`}/>
      <Metric label="最高累计收益" value={usd(stats.top)} note="已观测值"/><Metric label="最高累计收益率" value={pct(stats.topRate)} note="已观测值"/>
      <Metric label="最近成交前累计收益" value={usd(stats.before?.total)} note="按该笔成交价估算"/><Metric label="最近成交前收益率" value={pct(stats.before?.rate)} note="按该笔成交价估算"/>
      <Metric label="累计买入支出" value={usd(b.bought)}/><Metric label="净分红 / 总费用" value={usd(b.dividends)} note={`${usd(b.fees)} 费用`}/>
    </div><Methodology/></>;
}
