import { useEffect, useMemo, useState } from 'react';
import { hasPeriodOpening, tradeDay } from '../../portfolio';
import { newYorkDay } from '../../ai/market-clock.mjs';
import type { DayPlan } from '../../ai/day-plan';
import type { OrderFeed } from '../../ai/broker-orders';
import { portfolioStats } from '../../lib/portfolio-stats';
import { readNotes, writeNotes } from '../../lib/portfolio-review';
import { Button, Intro } from '../ui';
import {signed,tone,type PortfolioProps} from './shared';
import { ProfitChart } from './profit-chart';
import { ProfitCalendar } from './profit-calendar';
import { ReviewPanel, RiskPanel } from './review-panels';
import css from './review.module.css';

// Keep drafts on the authenticated workspace, including while the page is
// unmounted. Never put unsaved personal notes in storage or in the URL.
export function useJournalDraft(saved=''){
  const [draft,update]=useState(()=>({notes:readNotes(saved),base:saved,day:'all'}));
  useEffect(()=>{
    update(prev=>{
      if(prev.base===saved)return prev;
      if(writeNotes(prev.notes)===prev.base||writeNotes(prev.notes)===saved)return {...prev,base:saved,notes:readNotes(saved)};
      return prev;
    });
  },[saved]);
  return {draft,update,saved};
}

type Journal=ReturnType<typeof useJournalDraft>;
type SaveProps={onSaveNote:(note: string)=>void;saving:boolean};
function JournalCard({journal,today,saving,onSaveNote}:SaveProps & {journal:Journal;today:string}){
  const {draft,update,saved}=journal;
  const {notes,day}=draft;
  const dates=Object.keys(notes).filter(key=>key!=='all'&&notes[key]).sort().reverse();
  const serialized=writeNotes(notes);
  const dirty=saved!==serialized;
  const conflict=dirty && draft.base!==saved;
  const pick=(day:string)=>update(prev=>({...prev,day}));
  return <section className="card journal" aria-label="复盘笔记">
    <div className={css.head}>
      <h2>复盘笔记</h2>
      <div className="range-picker" role="group" aria-label="笔记范围">
        <button type="button" aria-pressed={day==='all'} onClick={()=>pick('all')}>总笔记</button>
        <button type="button" aria-pressed={day!=='all'} onClick={()=>pick(day==='all'?today:day)}>按日</button>
      </div>
    </div>
    {day!=='all' && <div className={css.dates}>
      <input aria-label="笔记日期（美东）" type="date" max={today} value={day} onChange={e=>{if(e.target.value && e.target.validity.valid)pick(e.target.value);}}/>
      {!!dates.length&&<select aria-label="已有日记" value="" onChange={e=>{if(e.target.value)pick(e.target.value);}}>
        <option value="">已有笔记 ({dates.length})</option>
        {dates.map(key=><option key={key} value={key}>{key}</option>)}
      </select>}
    </div>}
    <label className="field"><span className="visually-hidden">{day==='all'?'总复盘笔记':day+' 复盘笔记'}</span>
      <textarea id="review-note" maxLength={20000} rows={4} placeholder="记录本次操作的原因、结果和下次要改进的地方"
        value={notes[day]??''} disabled={saving}
        onChange={e=>{const text=e.target.value;update(prev=>({...prev,notes:{...prev.notes,[day]:text}}));}}/>
    </label>
    {conflict && <p className="notice">云端笔记已更新，草稿仍保留。请核对后手动合并。
      <button type="button" className="text-button" onClick={()=>update(prev=>({...prev,notes:readNotes(saved),base:saved}))}>放弃草稿并载入云端笔记</button>
      <button type="button" className="text-button" onClick={()=>update(prev=>({...prev,base:saved}))}>继续使用当前草稿</button>
    </p>}
    <div className={css.head}>
      <small role="status">{serialized.length>20000?'笔记总长度超限，需减少 '+(serialized.length-20000)+' 字':dirty?'草稿未保存 · 切换页面保留，刷新或退出清除':'所有笔记共用 20,000 字 · 美东日期'}</small>
      <Button kind="secondary full" action="save-note" disabled={saving||conflict||serialized.length>20000}
        onClick={()=>onSaveNote(serialized)}>{saving?'保存中…':'保存笔记'}</Button>
    </div>
  </section>;
}

export function Performance({ state, market, quote, onSaveNote, saving, journal, managed, plan, orderFeed }: PortfolioProps & SaveProps & {
  quote:React.ReactNode;journal:Journal;plan?:DayPlan;orderFeed?:OrderFeed;
}) {
  const today=newYorkDay(Date.now());
  const currentYear=Number(today.slice(0,4));
  const firstYear=useMemo(()=>Math.min(currentYear, ...(state.ledger??[]).map(t=>Number(tradeDay(t).slice(0,4)))),[state.ledger,currentYear]);
  const [selectedYear, setYear] = useState('');
  const year=Number(selectedYear)>=firstYear?selectedYear:String(currentYear);
  const [metric, setMetric] = useState('amount');
  const openNote=(day:string)=>{
    journal.update(prev=>({...prev,day}));
    requestAnimationFrame(()=>document.getElementById('review-note')?.focus());
  };
  const masked=state.preferences.mask;
  const stats=useMemo(()=>portfolioStats(state.ledger??[],market,state.ledgerSplits),[state.ledger,market,state.ledgerSplits]);
  const result = useMemo(() => {
    const entries = state.ledger ?? []; const {points}=stats;
    const years = Array.from({ length: currentYear - firstYear + 1 }, (_, i) => String(currentYear - i));
    const prior = points.filter(p => p.day.slice(0, 4) < year).at(-1); const selected = points.filter(p => p.day.startsWith(year));
    // A missing last close must not hide the valid part of the year's curve.
    const opening = hasPeriodOpening(prior,year+'-01-01',entries.length?tradeDay(entries[0]):'');
    const curve = selected.map(p => {
      const denominator = (prior?.marketValue ?? 0) + p.bought - (prior?.bought ?? 0);
      const amount = p.total === null || !opening ? null : p.total - (prior?.total ?? 0);
      const gapReason = !opening ? '缺少年初估值，无法计算当年收益' : p.gapReason;
      return { day: p.day, gapReason, n: metric === 'amount' ? amount : amount !== null && denominator > 0 ? amount / denominator * 100 : null };
    });
    return { years, curve, points, annual: curve.at(-1)?.n ?? null };
  }, [state.ledger, stats, year, firstYear, currentYear, metric]);
  return <><Intro>收益明细</Intro><div className="performance-grid">
    <section className="card performance-curve">
    {quote}
    <div className="performance-controls"><label>年份 <select id="profit-year" value={year} onChange={e => setYear(e.target.value)}>{result.years.map(y => <option key={y}>{y}</option>)}</select></label><select id="profit-metric" aria-label="曲线指标" value={metric} onChange={e => setMetric(e.target.value)}><option value="amount">收益金额</option><option value="rate">收益率</option></select></div>
    <small>{year} 年累计收益{metric==='rate'?'率':''} · 美东交易日</small>
    <div className={`value-big num ${tone(result.annual,masked)}`}>{signed(result.annual,masked,metric==='rate')}</div>
    {!masked && <ProfitChart curve={result.curve} year={year} metric={metric}/>}</section>
    <ProfitCalendar points={result.points} entries={state.ledger ?? []} sales={stats.sales} masked={masked} openNote={openNote}
      today={today} firstYear={Math.min(firstYear,2026)}/>
    {masked?<p className="card journal">隐私模式已隐藏交易复盘、组合风险和笔记。</p>:<>
      <ReviewPanel stats={stats} entries={state.ledger??[]} today={today} plan={plan} orderFeed={orderFeed}/>
      <RiskPanel stats={stats} managed={managed}/>
      <JournalCard journal={journal} today={today} saving={saving} onSaveNote={onSaveNote}/>
    </>}
  </div></>;
}
