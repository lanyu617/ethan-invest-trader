import { useEffect, useMemo, useState } from 'react';
import { beijingDay, history, periods } from '../../portfolio';
import { Button, Intro } from '../ui';
import {signed,tone,type PortfolioProps} from './shared';
import { ProfitChart } from './profit-chart';
import { ProfitCalendar } from './profit-calendar';
export function Performance({ state, market, quote, onSaveNote, saving }: PortfolioProps & { quote: React.ReactNode; onSaveNote: (note: string) => void; saving: boolean }) {
  const [year, setYear] = useState(String(new Date(Date.now() + 28800000).getUTCFullYear()));
  const [metric, setMetric] = useState('amount');
  const [note, setNote] = useState(state.reviewNote ?? '');
  useEffect(() => setNote(state.reviewNote ?? ''), [state.reviewNote]);
  const masked=state.preferences.mask;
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
    return { years, curve, points, annual: curve.at(-1)?.n ?? null };
  }, [state.ledger, market, year, metric]);
  return <><Intro>收益明细</Intro><div className="performance-grid">
    <section className="card performance-curve">
    {quote}
    <div className="performance-controls"><label>年份 <select id="profit-year" value={year} onChange={e => setYear(e.target.value)}>{result.years.map(y => <option key={y}>{y}</option>)}</select></label><select id="profit-metric" aria-label="曲线指标" value={metric} onChange={e => setMetric(e.target.value)}><option value="amount">收益金额</option><option value="rate">收益率</option></select></div>
    <small>{year} 年累计收益{metric==='rate'?'率':''}</small>
    <div className={`value-big num ${tone(result.annual,masked)}`}>{signed(result.annual,masked,metric==='rate')}</div>
    {!masked && <ProfitChart curve={result.curve} year={year} metric={metric}/>}</section>
    <ProfitCalendar points={result.points} entries={state.ledger ?? []} masked={state.preferences.mask}/>
    <section className="card journal"><label className="field"><span>复盘笔记</span><textarea id="review-note" maxLength={20000} rows={4} placeholder="记录本次操作的原因、结果和下次要改进的地方" value={note} onChange={e => setNote(e.target.value)}/></label><Button kind="secondary full" action="save-note" disabled={saving} onClick={() => onSaveNote(note)}>{saving ? '保存中…' : '保存笔记'}</Button></section></div></>;
}
