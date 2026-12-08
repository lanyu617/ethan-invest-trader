import { useMemo, useState } from 'react';
import { beijingDay, periods, type history, type Entry } from '../../portfolio';
import { calendarSlots, type CalendarPeriod } from '../../lib/profit-calendar';

export function ProfitCalendar({ points, entries, masked }: { points: ReturnType<typeof history>; entries: Entry[]; masked: boolean }) {
  const today = beijingDay(new Date().toISOString());
  const [period, setPeriod] = useState<CalendarPeriod>('day');
  const [month, setMonth] = useState(today.slice(0, 7));
  const [metric, setMetric] = useState('amount');
  const rows = useMemo(() => new Map(periods(points, period, entries).map(row => [row.key, row])), [points, period, entries]);
  const slots = calendarSlots(period, month, today);
  const monthly = period === 'day' || period === 'week';
  const firstYear = Math.min(2026, ...entries.map(entry => Number(beijingDay(entry.at).slice(0, 4))));
  const canPrevious = monthly ? month > `${firstYear}-01` : Number(month.slice(0, 4)) > firstYear;
  const canNext = monthly ? month < today.slice(0, 7) : month.slice(0, 4) < today.slice(0, 4);
  function move(direction: number) {
    const date = new Date(`${month}-01T00:00:00Z`);
    date.setUTCMonth(date.getUTCMonth() + direction * (monthly ? 1 : 12));
    setMonth(date.toISOString().slice(0, 7) > today.slice(0, 7) ? today.slice(0, 7) : date.toISOString().slice(0, 7));
  }
  return <section className="card profit-calendar" aria-label="收益日历">
    <div className="calendar-heading"><h2>收益日历</h2><div className="calendar-metrics" aria-label="日历收益指标">{[['amount', '金额'], ['rate', '收益率']].map(([value, label]) => <button key={value} type="button" aria-pressed={metric === value} onClick={() => setMetric(value)}>{label}</button>)}</div></div>
    <div className="period-tabs">{(['day', 'week', 'month', 'year'] as const).map((value, i) => <button key={value} type="button" data-action={`profit-period:${value}`} className={period === value ? 'active' : ''} aria-pressed={period === value} onClick={() => setPeriod(value)}>{['日', '周', '月', '年'][i]}</button>)}</div>
    <div className="calendar-navigation">
      {period !== 'year' && <button type="button" aria-label={monthly ? '上个月' : '上一年'} disabled={!canPrevious} onClick={() => move(-1)}>‹</button>}
      <strong aria-live="polite">{period === 'year' ? '2026 年起' : `${month.slice(0, 4)} 年${monthly ? ` ${Number(month.slice(5))} 月` : ''}`}</strong>
      {period !== 'year' && <button type="button" aria-label={monthly ? '下个月' : '下一年'} disabled={!canNext} onClick={() => move(1)}>›</button>}
    </div>
    <div className="calendar-meta"><span>{metric === 'amount' ? '收益金额 · USD' : '收益率 · %'}</span><span>{period === 'week' ? '周一至周日' : '北京时间'}</span></div>
    {period === 'day' && <div className="calendar-weekdays" aria-hidden="true">{['日', '一', '二', '三', '四', '五', '六'].map(day => <span key={day}>{day}</span>)}</div>}
    <div className={`calendar-grid calendar-grid-${period}`}>
      {period === 'day' && Array.from({ length: new Date(`${month}-01T00:00:00Z`).getUTCDay() }, (_, i) => <div key={`blank-${i}`} aria-hidden="true"/>)}
      {slots.map(slot => {
        const row = rows.get(slot.key), future = slot.start > today;
        const value = !future && row?.complete ? metric === 'amount' ? row.pnl : row.rate : null;
        const current = slot.start <= today && slot.end >= today;
        const tone = masked || value === null || Math.abs(value) < .005 ? 'neutral' : value > 0 ? 'positive' : 'negative';
        const display = future ? '—' : row && !row.complete ? '不完整' : value === null ? '—' : masked ? '••••' : `${value > 0 ? '+' : ''}${value.toFixed(2)}${metric === 'rate' ? '%' : ''}`;
        return <div key={slot.key} className={`calendar-cell ${tone}${current ? ' is-current' : ''}${future ? ' is-future' : ''}`} aria-current={current ? 'date' : undefined} aria-label={`${slot.label}${current ? '，当前' : ''}，${display}`} title={`${slot.start} — ${slot.end}：${display}`}>
          <span className="calendar-cell-label">{slot.label}</span><strong className="num" style={period === 'day' ? { fontSize: `clamp(7px, ${150 / Math.max(5, display.length)}cqi, 10px)` } : undefined}>{display}</strong>
        </div>;
      })}
    </div>
    {/* 未结束周期累计至最新估值；周一开周、跨月不截断。缺失估值不补零。 */}
  </section>;
}
