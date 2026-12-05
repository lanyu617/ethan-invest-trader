import { useEffect, useMemo, useState } from 'react';
import { beijingDay, history, periods } from '../../portfolio';
import { formatters } from '../../lib/format';
import { Button, Intro } from '../ui';
import { Methodology, type PortfolioProps } from './shared';
import { ProfitChart } from './profit-chart';
export function Performance({ state, market, quote, onSaveNote, saving }: PortfolioProps & { quote: React.ReactNode; onSaveNote: (note: string) => void; saving: boolean }) {
  const [year, setYear] = useState(String(new Date(Date.now() + 28800000).getUTCFullYear()));
  const [period, setPeriod] = useState('month'); const [metric, setMetric] = useState('amount');
  const [note, setNote] = useState(state.reviewNote ?? '');
  useEffect(() => setNote(state.reviewNote ?? ''), [state.reviewNote]);
  const { usd, pct } = formatters(state.preferences.mask);
  const result = useMemo(() => {
    const entries = state.ledger ?? []; const points = history(entries, market);
    const currentYear = new Date(Date.now() + 28800000).getUTCFullYear();
    const firstYear = entries.length ? Math.min(currentYear, ...entries.map(t => Number(beijingDay(t.at).slice(0, 4)))) : currentYear;
    const years = Array.from({ length: currentYear - firstYear + 1 }, (_, i) => String(currentYear - i));
    const prior = points.filter(p => p.day.slice(0, 4) < year).at(-1); const selected = points.filter(p => p.day.startsWith(year));
    const complete = periods(points, 'year', entries).find(p => p.key === year)?.complete ?? false;
    const curve = selected.map(p => {
      const denominator = (prior?.marketValue ?? 0) + p.bought - (prior?.bought ?? 0);
      const amount = p.total === null || !complete ? null : p.total - (prior?.total ?? 0);
      return { day: p.day, n: metric === 'amount' ? amount : amount !== null && denominator > 0 ? amount / denominator * 100 : null };
    });
    const rows = periods(points, period, entries).filter(p => {
      if (period !== 'week') return p.key.startsWith(year);
      const start = p.key.slice(0, 10); const end = new Date(Date.parse(start) + 6 * 86400000).toISOString().slice(0, 10);
      return start <= `${year}-12-31` && end >= `${year}-01-01`;
    }).reverse();
    const last = selected.at(-1);
    return { years, curve, rows, annual: last?.total == null || !complete ? null : last.total - (prior?.total ?? 0) };
  }, [state.ledger, market, year, period, metric]);
  return <><Intro english="PERFORMANCE">收益明细</Intro>{quote}
    <div className="performance-controls"><label>年份 <select id="profit-year" value={year} onChange={e => setYear(e.target.value)}>{result.years.map(y => <option key={y}>{y}</option>)}</select></label><select id="profit-metric" aria-label="曲线指标" value={metric} onChange={e => setMetric(e.target.value)}><option value="amount">收益金额</option><option value="rate">收益率</option></select></div>
    <section className="card"><small>{year} 年累计收益</small><div className="value-big num">{usd(result.annual)}</div>{state.preferences.mask ? <p>金额已隐藏</p> : <ProfitChart curve={result.curve} year={year} metric={metric}/>}<p className="section-note">按已有估值点绘制，缺失日期不补造。</p></section>
    <div className="period-tabs">{[['day', '日'], ['week', '周'], ['month', '月'], ['year', '年']].map(([p, label]) => <button key={p} type="button" data-action={`profit-period:${p}`} className={p === period ? 'active' : ''} aria-pressed={p === period} onClick={() => setPeriod(p)}>{label}</button>)}</div>
    <div className="card"><div className="profit-table-head"><span>日期 / 周一开始</span><span>收益 / 收益率</span></div>{result.rows.length ? result.rows.map(r => <div className="info-row" key={r.key}><span>{r.key}</span><span>{r.complete ? usd(r.pnl) : '数据不全'}<br/><small>{r.complete ? pct(r.rate) : '—'}</small></span></div>) : <p className="small">暂无可计算的历史收益。</p>}</div>
    <section className="card"><label className="field"><span>复盘笔记</span><textarea id="review-note" maxLength={20000} rows={4} value={note} onChange={e => setNote(e.target.value)}/></label><Button kind="secondary full" action="save-note" disabled={saving} onClick={() => onSaveNote(note)}>{saving ? '保存中…' : '保存笔记'}</Button></section><Methodology/></>;
}
