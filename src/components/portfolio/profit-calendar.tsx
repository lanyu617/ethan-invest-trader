import { useMemo, useState } from 'react';
import { beijingDay, isCash, periods, symbolOf, type history, type Entry, type Sale } from '../../portfolio';
import { calendarSlots, type CalendarPeriod, type CalendarSlot } from '../../lib/profit-calendar';
import { reviewPeriod } from '../../lib/portfolio-review';
import { formatters, beijingTime } from '../../lib/format';
import { Figure, Gain } from './review-panels';
import css from './review.module.css';

const labels={buy:'买入',sell:'卖出',dividend:'分红',income:'分红或调整',split:'拆股',cash:'入金','cash-out':'出金'};
const {usd,qty}=formatters(false);

function PeriodReview({slot,entries,sales,row,openNote,close}:{
  slot:CalendarSlot;entries:Entry[];sales:Sale[];row?:ReturnType<typeof periods>[number];
  openNote:(day:string)=>void;close:()=>void;
}){
  const report=reviewPeriod(entries,sales,slot.start,slot.end);
  const sold=new Map(report.sold.map(s=>[s.entry.id,s.profit]));
  const day=slot.start===slot.end;
  const pnl=row?.complete?row.pnl:null;
  return <div className={css.period} aria-label="区间明细" role="region">
    <div className={css.head}>
      <h3>{day?slot.start:slot.start+' 至 '+slot.end}</h3>
      <button type="button" className="text-button" onClick={close}>收起</button>
    </div>
    <div className={css.grid}>
      <Figure label="区间收益"><Gain amount={pnl}/></Figure>
      <Figure label="卖出已实现"><Gain amount={report.realized}/></Figure>
      <Figure label="浮盈亏变化"><Gain amount={pnl===null?null:pnl-report.realized-report.income}/></Figure>
      <Figure label="分红与调整"><Gain amount={report.income}/></Figure>
    </div>
    {pnl===null && <p className={css.note}>{row?'期初或区间内缺少有效估值。':'暂无区间估值。'}成交与费用仍按流水列出。</p>}
    <p className={css.note}>按北京时间分组 · {report.rows.length} 条流水 · 已计费用 {usd(report.fees)}</p>
    <div className={css.scroll}>
      {report.rows.map(t=><div className={css.row} key={t.id}>
        <div>{!isCash(t.kind)&&t.kind!=='income'?symbolOf(t)+' ':''}{labels[t.kind]}
          <small>{t.tradeDate?t.tradeDate+' 美东':beijingTime(t.at)}</small>
        </div>
        <div>{t.kind==='split'?qty(t.shares)+' → '+qty(t.price):t.kind==='sell'||t.kind==='buy'?qty(t.shares)+' 股 × '+usd(t.price):usd(t.price)}
          {sold.has(t.id)&&<small>已实现 <Gain amount={sold.get(t.id)!}/></small>}
          {t.fee>0 && <small>费用 {usd(t.fee)}</small>}
        </div>
      </div>)}
    </div>
    {day&&<button type="button" className="text-button" onClick={()=>openNote(slot.start)}>查看或编写当日笔记</button>}
  </div>;
}

export function ProfitCalendar({ points, entries, masked, sales, openNote }: {
  points:ReturnType<typeof history>;entries:Entry[];masked:boolean;sales:Sale[];openNote:(day:string)=>void;
}) {
  const today = beijingDay(new Date().toISOString());
  const [period, setPeriod] = useState<CalendarPeriod>('day');
  const [month, setMonth] = useState(today.slice(0, 7));
  const [metric, setMetric] = useState('amount');
  const [selected,select]=useState('');
  const rows = useMemo(() => new Map(periods(points, period, entries).map(row => [row.key, row])), [points, period, entries]);
  const slots = calendarSlots(period, month, today);
  const chosen=slots.find(slot=>slot.key===selected);
  const monthly = period === 'day' || period === 'week';
  const firstYear = Math.min(2026, ...entries.map(entry => Number(beijingDay(entry.at).slice(0, 4))));
  const canPrevious = monthly ? month > `${firstYear}-01` : Number(month.slice(0, 4)) > firstYear;
  const canNext = monthly ? month < today.slice(0, 7) : month.slice(0, 4) < today.slice(0, 4);
  function move(direction: number) {
    select('');
    const date = new Date(`${month}-01T00:00:00Z`);
    date.setUTCMonth(date.getUTCMonth() + direction * (monthly ? 1 : 12));
    setMonth(date.toISOString().slice(0, 7) > today.slice(0, 7) ? today.slice(0, 7) : date.toISOString().slice(0, 7));
  }
  return <section className="card profit-calendar" aria-label="收益日历">
    <div className="calendar-heading"><h2>收益日历</h2><div className="calendar-metrics" aria-label="日历收益指标">{[['amount', '金额'], ['rate', '收益率']].map(([value, label]) => <button key={value} type="button" aria-pressed={metric === value} onClick={() => setMetric(value)}>{label}</button>)}</div></div>
    <div className="period-tabs">{(['day', 'week', 'month', 'year'] as const).map((value, i) => <button key={value} type="button" data-action={`profit-period:${value}`} className={period === value ? 'active' : ''} aria-pressed={period === value} onClick={() => {setPeriod(value);select('');}}>{['日', '周', '月', '年'][i]}</button>)}</div>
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
        return <button type="button" key={slot.key} disabled={future||masked} aria-expanded={!masked&&selected===slot.key}
          onClick={()=>select(selected===slot.key?'':slot.key)}
          className={`calendar-cell ${tone}${current ? ' is-current' : ''}${future ? ' is-future' : ''} ${css.cell}`} aria-current={current ? 'date' : undefined} aria-label={`${slot.label}${current ? '，当前' : ''}，${display}`} title={`${slot.start} — ${slot.end}：${display}`}>
          <span className="calendar-cell-label">{slot.label}</span><strong className="num" style={period === 'day' ? { fontSize: `clamp(7px, ${150 / Math.max(5, display.length)}cqi, 10px)` } : undefined}>{display}</strong>
        </button>;
      })}
    </div>
    {!masked && (chosen?<PeriodReview slot={chosen} entries={entries} sales={sales} openNote={openNote} row={rows.get(chosen.key)} close={()=>select('')}/>:<p className={css.note}>点选日期或区间查看收益来源、成交与费用。</p>)}
  </section>;
}
