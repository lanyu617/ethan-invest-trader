'use client';
import { lazy, memo, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import type { AppState } from '../core';
import { isLegacyReport, portfolioFingerprint, type AnalysisReport, type Budget } from '../ai/types';
import { ACTION_LABELS } from '../ai/plan';
import { MAX_LOTS, STANDARD_RULE } from '../ai/snowball';
import { clearLocalReports, downloadReport, localReports, saveLocalReport } from '../ai/local-reports';
import { api, errorMessage } from '../lib/client-api';
import { Button, Field, Icon } from './ui';
import { SectionNav } from './section-nav';
import type { ResearchPreview } from '../ai/types';
import { ResearchPanel } from './research-panel';
import { DayPlanCard } from './day-plan';
import { sameRisk, type DayPlan } from '../ai/day-plan';
import { StrategyMemory, useDecisionMemory } from './strategy-memory';
import type { ExecutionStats } from '../ai/decision-memory';
import type { Market } from '../portfolio';
const StrategyPerformance = lazy(()=>import('./strategy-performance').then(m=>({default:m.StrategyPerformance})));
import { savedDayRisk, useDayPlan } from '../hooks/use-day-plan';
import styles from './research-panel.module.css';

interface Status { configured: boolean; model: string; budget: Budget; budgetBuffer?: number; reserveBasic: number; reserveNews: number }
type SavedReport = AnalysisReport & { scheduled?: boolean };
const historyKey = (owner:string) => 'ethan-cleared-review:'+owner;
const money = (micros: number) => '$' + (micros / 1e6).toFixed(4);
const compactMoney = (micros: number) => money(micros).replace(/(\.\d\d)00$/, '$1');
const strategies = [
  {id:'research',name:'两仓滚雪球',detail:'五档低接 · 移动止盈'},
  {id:'fixed',name:'固定跌幅',detail:'昨收下方 3%'},
  {id:'staged',name:'逐级低接',detail:'跌幅 3% 至 6%'},
] as const;
const usd = (n: number | null) => n == null ? '—' : n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const time = (at: string) => new Date(at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
const verdicts = { observe: '先观察', consider: '有条件考虑', avoid: '暂不适合' };
function CycleSummary({ report }: { report: AnalysisReport }) {
  const cycle = report.plan?.cycle;
  if (!cycle || !report.trading) return null;
  const { lots, riskSettings } = report.trading;
  const quote = report.plan?.entry;
  return <div className="card">
    <div className="between"><h3>分批滚动</h3><strong>{cycle.count} 批持仓</strong></div>
    <p>{riskSettings.staged ? '逐级低接' : '固定跌幅'} · 下跌阈值 {cycle.dip}% · 反弹目标 {cycle.rebound}%</p>
    <div className={styles.pairs}>
      <span>上日收盘 <strong>{usd(cycle.priorClose)}</strong></span>
      {cycle.limit!==null && <span>本日观察价 <strong>{usd(cycle.limit)}</strong></span>}
      <span>保留现金 <strong>{usd(cycle.reserve)}</strong></span>
      <span>可用于滚动 <strong>{usd(cycle.availableCash)}</strong></span>
    </div>
    <p className="section-note">最多 {MAX_LOTS} 批，每日限买一批。{cycle.boughtToday ? '今日已买入。' : '剩余 '+cycle.slots+' 个批次名额。'}卖出资金次日再用。</p>
    {!!lots?.length && <details className={styles.fold} open={lots.length<=5}>
      <summary>持仓批次与反弹目标</summary>
      {lots.map((lot,i)=>{
        const reached = quote != null && quote >= lot.target;
        const status = !lot.eligible ? '次日起评估' : !lot.whole ? '碎股待核对' : reached ? '已到目标' : '等待反弹';
        return <div className="info-row" key={i}>
          <span>{lot.day}<br/><small>买入 {usd(lot.price)} · {+lot.shares.toFixed(6)} 股</small></span>
          <span>{usd(lot.target)}<br/><small>{status}</small></span>
        </div>;
      })}
      <p className="section-note">按美东交易日统计，已折算拆股，卖出优先匹配低成本批次。</p>
    </details>}
  </div>;
}

function Usage({ status, dual, news, busy, refresh }: {
  status: Status | null; dual: boolean; news: boolean; busy: boolean; refresh: () => Promise<void>;
}) {
  const budget=status?.budget;
  const labels: Record<string,string> = { complete: '已完成', failed: '未完成', pending: '进行中', uncertain: '费用待确认' };
  return <section className={'card '+styles.billing} aria-label="费用与余额">
    <details className={styles.fold}>
      <summary><span>应用本月费用</span><span className={styles.meta}>{budget?'预估 '+compactMoney(budget.spent):'—'}</span></summary>
      {budget && <div className={styles.budgetGrid}>
        <div className={styles.value}><small>应用月预算</small><strong>{compactMoney(budget.limit)}</strong></div>
        <div className={styles.value}><small>应用可用预算</small><strong>{compactMoney(budget.remaining)}</strong></div>
        <div className={styles.value}><small>请求预留</small><strong>{compactMoney(budget.reserved)}</strong></div>
        {status?.budgetBuffer!==undefined && <div className={styles.value}><small>计费缓冲</small><strong>{compactMoney(status.budgetBuffer)}</strong></div>}
      </div>}
      <p className={styles.note}>按北京时间自然月统计，仅含本应用的调用。</p>
      {dual && <p className={styles.note}>以 3 只证券为例，分析输入约 {news?'4,300 token，另计新闻检索':'3,500 token'}。</p>}
      <div className={styles.line}>
        <small>{budget?.month}</small>
        <button className="text-button" type="button" disabled={busy} onClick={()=>void refresh()}>刷新费用</button>
      </div>
      {!!budget?.recent.length && <details className={styles.fold}>
        <summary>最近调用</summary>
        {budget.recent.map(r=><div key={r.id} className="info-row">
          <span>{time(r.at)}<br/><small>{labels[r.status]??r.status}</small></span>
          <span>{money(r.amount)}{['pending','uncertain'].includes(r.status)?' 预留':''}</span>
        </div>)}
      </details>}
    </details>
    <a className={styles.billingLink} href="https://platform.openai.com/settings/organization/billing/overview" target="_blank" rel="noopener noreferrer">
      <span>OpenAI 账户余额</span><span>官网查看<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 18 18 6M7 6h11v11"/></svg></span>
    </a>
  </section>;
}

function ReportDetails({ report, stale, legacy }: { report:AnalysisReport; stale:boolean; legacy:boolean }) {
  const {trading,plan,content}=report;
  return <section className="card">
    {trading && <>
      <h3>仓位与回撤场景</h3>
      <p className={styles.note}>当前 {trading.currentPositionPct === null?'—':trading.currentPositionPct.toFixed(1)+'%'} · 上限 {trading.riskSettings.maxPositionPct}% · 回撤参考 {trading.riskSettings.maxLossPct}%</p>
      <details className={styles.fold}>
        <summary>比较不同仓位</summary>
        <table className={styles.table}>
          <thead><tr><th>目标仓位</th><th>可达仓位</th><th>压力损失</th></tr></thead>
          <tbody>{trading.scenarios.map(s=><tr key={s.targetPct}>
            <td>{s.targetPct}%{s.canAddNow && !stale && <small className={styles.tinted}>可复核加仓</small>}</td>
            <td>{s.actualPct===null?'—':s.actualPct.toFixed(1)+'%'}</td>
            <td>{usd(s.loss)}<small className={s.lossPct!==null&&!s.withinRisk?styles.loss:undefined}>
              {s.lossPct===null?'—':s.lossPct.toFixed(1)+'%'+(s.withinRisk?'':' 超出参考')}
            </small></td>
          </tr>)}</tbody>
        </table>
        <p className={styles.note}>保持其他持仓不变，按 2 ATR 估算全账户压力损失。</p>
      </details>
    </>}
    {plan && <details className={styles.fold}>
      <summary>风险额度与行情</summary>
      <div className={styles.grid}>
        <div className={styles.value}><small>剩余风险额度</small><strong>{usd(plan.remainingRisk)}</strong></div>
        <div className={styles.value}><small>超出仓位上限</small><strong>{usd(plan.excessPosition)}</strong></div>
        <div className={styles.value}><small>回撤参考额</small><strong>{usd(plan.riskBudget)}</strong></div>
        <div className={styles.value}><small>压力损失</small><strong>{usd(plan.existingRisk)}</strong></div>
        <div className={styles.value}><small>参考价</small><strong>{usd(plan.entry)}</strong></div>
        <div className={styles.value}><small>风险参考价</small><strong>{usd(plan.stop)}</strong></div>
      </div>
      <p className={styles.note}>观察期 {plan.horizonSessions} 个交易日<br/>报价 {time(plan.quoteAt)}<br/>日线 {plan.dailyAt?time(plan.dailyAt):'—'}</p>
      <ul>{plan.assumptions.map(t=><li key={t}>{t}</li>)}</ul>
    </details>}
    {!legacy && <details className={styles.fold}>
      <summary>判断依据</summary>
      <ul>{content.evidence.map((t,i)=>{
        const source=report.evidenceSources?.find(s=>s.id===content.evidenceRefs?.[i]);
        return <li key={i}>{t}{source&&<small><br/>{source.url?<a href={source.url} target="_blank" rel="noopener noreferrer">{source.title}</a>:source.title} · {source.id.startsWith('NEWS_')?'检索于 ':''}{time(source.at)}</small>}</li>;
      })}</ul>
    </details>}
    {!!report.events?.length && <details className={styles.fold}>
      <summary>市场事件</summary>
      {report.events.map((e,i)=><div key={i}>
        <p><a href={e.url} target="_blank" rel="noopener noreferrer">{e.title}</a></p>
        <small>发布 {e.publishedAt?time(e.publishedAt):'未核实'}<br/>事件 {e.eventAt?time(e.eventAt):'未核实'}</small>
      </div>)}
    </details>}
    {report.sources.length>0 && <details className={styles.fold}>
      <summary>新闻来源</summary>
      <ul>{report.sources.map((s,i)=><li key={i}><a href={s.url} target="_blank" rel="noopener noreferrer">{s.title}</a></li>)}</ul>
    </details>}
    <details className={styles.fold}>
      <summary>风险与数据</summary>
      <ul>{[...(legacy?[]:content.risks),...report.limitations].map((t,i)=><li key={i}>{t}</li>)}</ul>
      <p className={styles.note}>行情 {time(report.quoteAt)}</p>
    </details>
  </section>;
}

function ReportBody({ report, stale, legacy }: { report:AnalysisReport; stale:boolean; legacy:boolean }) {
  const {trading,plan,content,research}=report;
  return <article className={styles.report}>
    {legacy && <p className="notice">旧版报告仅展示短线部分，请重新生成完整短线分析。下载可保留原报告。</p>}
    {!legacy && <section className="card">
      <h2>{content.summary}</h2>
      <p>{content.regime}</p>
      <p>{content.portfolio}</p>
      {!stale && <p className={styles.takeaway}><strong>下一步</strong>{content.nextStep}</p>}
    </section>}
    <section className="card">
      {plan && <div className="ai-strategy">
        <small>{stale?'历史判断':'TQQQ'}</small>
        <h3>{plan.cycle && plan.action==='conditional_buy' && !trading?.ideas.buy.shares?'暂缓新增':ACTION_LABELS[plan.action]}</h3>
        {!research && !!plan.reasons.length && <p className={styles.note}>{plan.reasons.join('。')}</p>}
        {!stale && !research && <div className={styles.grid}>
          <div className={styles.value}><small>现金</small><strong>{usd(report.snapshot.cash)}</strong></div>
          <div className={styles.value}><small>新增上限 · {plan.maxShares} 股</small><strong>{usd(report.snapshot.maxAdditionalBuy)}</strong></div>
        </div>}
      </div>}
      {content.strategies.filter(s=>s.kind==='short').map(s=><div className={'ai-strategy '+styles.advice} key={s.kind}>
        <div className={styles.line}><h3>短线方案</h3><span className={styles.tag}>{verdicts[s.verdict]}</span></div>
        <p>{s.reason}</p>
        <details className={styles.fold}><summary>买卖条件</summary>
          <dl><dt>买入</dt><dd>{s.trigger}</dd><dt>卖出</dt><dd>{s.exit}</dd><dt>何时失效</dt><dd>{s.invalidation}</dd></dl>
        </details>
      </div>)}
    </section>
    {research && !stale && <ResearchPanel key={report.id} plan={research}/>}
    {trading?.ideas && !research && !stale && <section className="card">
      <h3>买卖参考</h3>
      {(['buy','sell'] as const).map(side=>{
        const idea=trading.ideas[side];
        return <div className={styles.trade} key={side}>
          <div className={styles.line}><strong>{side==='buy'?'买入':'卖出'}</strong>
            <span>{idea.price===null?'暂缓':usd(idea.price)+' / 股 · '+idea.shares+' 股'}</span>
          </div>
          <p className={styles.note}>{idea.condition}</p>
        </div>;
      })}
    </section>}
    {!stale && <CycleSummary report={report}/>}
    <ReportDetails report={report} stale={stale} legacy={legacy}/>
  </article>;
}

function MinuteEvidence({data,archived=false}:{data:import('../ai/intraday').IntradayReport; archived?:boolean}) {
  const num=(n:number|null,unit='')=>n===null?'—':n.toFixed(2)+unit;
  return <section className="card" aria-label="嘉信分钟线">
    <h2>{archived?'计划生成时的信号 · 仅供回看':'盘中信号'}</h2>
    {Object.entries(data).map(([symbol,q])=><details key={symbol} className={styles.fold}>
      <summary>{symbol}<span className={styles.meta}>{q?'偏离 VWAP '+num(q.vsVwapPct,'%'):'分钟线不完整'}</span></summary>
      {q?<><p>截至 {time(q.through)} · {q.count} 个完整分钟</p>
        <p>{q.windows.map(w=>w.minutes+' 分 '+num(w.changePct,'%')).join(' · ')}</p>
        <p>VWAP 约 ${num(q.vwap)} · RSI 14 {num(q.rsi14)} · ATR 14 {num(q.atr14)}</p>
        <p>同时间量比 {num(q.relativeVolume,'×')} · 分钟收盘最大回撤 {num(q.maxCloseDrawdownPct,'%')}</p>
        {q.opening15 && <p>开盘 15 分钟区间 ${num(q.opening15.low)} – ${num(q.opening15.high)}</p>}
        <small>嘉信常规时段快照。VWAP 按分钟典型价估算，量比参考此前 {q.volumeDays} 个完整同期样本。</small>
      </>:<p>等待当日连续的完整分钟数据。</p>}
    </details>)}
  </section>;
}

export interface PlanSummary {
  latest?:DayPlan;
  stale:boolean;
  scheduled:boolean|null;
  now:number;
}

export const AiAnalysis = memo(function AiAnalysis({ state, owner, active, brokerOnly, orderFeed, onSummary, jump, accountRef, market, executions }: {
  orderFeed?:import('../ai/broker-orders').OrderFeed; brokerOnly:boolean; state:AppState; owner:string; active:boolean;
  market?: Market|null; executions?: ExecutionStats;
  accountRef?:string;
  onSummary:(s:PlanSummary)=>void; jump:{target:'plan'|'strategies'}|null;
}) {
  const [view,setView]=useState('today');
  const performance=view==='strategies'||view==='lab';
  const archive=view==='archive';
  useEffect(()=>{
    if(!active)setView('today');
  },[active]);
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  const [news, setNews] = useState(true);
  const [strategy, setStrategy] = useState('research');
  const dual=strategy==='research';
  const [calculation,setPreview]=useState<ResearchPreview|null>(null);
  const preview=archive?null:calculation;
  const [initialRisk]=useState(()=>savedDayRisk(owner));
  const [maxPosition, setMaxPosition] = useState(String(initialRisk.maxPositionPct));
  const [maxLoss, setMaxLoss] = useState(String(initialRisk.maxLossPct));
  const [reserve, setReserve] = useState(String(initialRisk.reserveCash));
  const [busy, setBusy] = useState(false); const [loading, setLoading] = useState(true);
  const masked = state.preferences.mask;
  const validRisk = maxPosition !== '' && maxLoss !== '' && reserve !== '' && Number(maxPosition) >= 1 && Number(maxPosition) <= 100 && Number(maxLoss) >= 0.1 && Number(maxLoss) <= 30 && Number(reserve) >= 0 && Number(reserve) <= 1e9;
  const risk={ maxPositionPct:Number(maxPosition), maxLossPct:Number(maxLoss), reserveCash:Number(reserve),
    ...(dual?{research:true}:{staged:strategy==='staged'}) };
  const desk=useDayPlan(owner,dual && validRisk && !masked,busy,active,risk,brokerOnly,orderFeed,accountRef);
  const fingerprint=useMemo(()=>portfolioFingerprint(state),[state]);
  const plan=desk.latestPlan;
  const invalid=!validRisk || !dual || desk.superseded || !!plan &&
    (!sameRisk(plan.risk,risk) || plan.portfolioFingerprint!==fingerprint || desk.now>=Date.parse(plan.expiresAt));
  useEffect(()=>onSummary({latest:plan,stale:invalid,scheduled:desk.scheduled,now:desk.now}),
    [onSummary,plan,invalid,desk.scheduled,desk.now]);
  const handled=useRef<typeof jump>(null);
  useEffect(()=>{
    if(!active || !jump || handled.current===jump) return;
    if(jump.target==='strategies') {
      handled.current=jump;
      setView('strategies');
      return;
    }
    if(view!=='today') {setView('today');return;}
    if(!dual) {
      if(!busy) {setStrategy('research');setPreview(null);}
      return;
    }
    const card=document.getElementById('today-plan');
    if(!card) return;
    handled.current=jump;
    card.focus({preventScroll:true});
    card.scrollIntoView({block:'start'});
  },[active,jump,view,dual,busy]);
  const [reports, setReports] = useState<SavedReport[]>([]);
  const memory=useDecisionMemory(owner,accountRef,brokerOnly,reports,market,executions,masked);
  const [historyReady,setHistoryReady]=useState(false);
  const [selectedId,setSelectedId]=useState('');
  const selected=(archive?reports.find(r=>r.id===selectedId):undefined)??reports[0]??null;
  const imported=useRef('');
  const report=preview?null:selected;
  const current=preview??report;
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearError,setClearError]=useState('');
  useEffect(()=>{
    if(!archive||masked){setConfirmClear(false);setClearError('');}
  },[archive,masked]);
  const [expiredReport, setExpiredReport] = useState('');
  useEffect(() => {
    if (!current) return;
    const timer = window.setTimeout(() => setExpiredReport(current.id), Math.max(0, Date.parse(current.expiresAt) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [current]);
  const alive = useRef(true); const inFlight = useRef(false);
  const refresh = async () => {
    try { const s = await api<Status>('ai'); if (alive.current) { setStatus(s); setError(''); } }
    catch (e) { if (alive.current) { setStatus(null); setError(errorMessage(e)); } }
    finally { if (alive.current) setLoading(false); }
  };
  useEffect(() => {
    alive.current = true; void refresh();
    void localReports(owner, brokerOnly).then(rows => { if (alive.current) setReports(rows); })
      .catch(e => { if (alive.current) setNotice(errorMessage(e)); })
      .finally(()=>{if(alive.current) setHistoryReady(true);});
    return () => { alive.current = false; };
    // The private workspace remounts after logout; reports are never read before login.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [owner, brokerOnly]);
  useEffect(()=>{
    const review=desk.review;
    if(!historyReady || masked || !review || imported.current===review.id) return;
    imported.current=review.id;
    if(reports.some(r=>r.id===review.id)) return;
    try { if(localStorage.getItem(historyKey(owner))===review.id) return; } catch { /* in-memory history */ }
    const next={...review,scheduled:true};
    setReports(rows=>[next,...rows].sort((a,b)=>Date.parse(b.createdAt)-Date.parse(a.createdAt)).slice(0,30));
    // A scheduled report may arrive while this page is open. Read the current
    // budget rather than overwriting newer manual usage with its snapshot.
    void api<Status>('ai').then(s=>{if(alive.current && !inFlight.current) setStatus(s);}).catch(()=>{});
    void saveLocalReport(owner,next).catch(e=>{if(alive.current) setNotice(errorMessage(e));});
  },[desk.review,historyReady,masked,owner,reports]);
  const clearHistory=async()=>{
    await clearLocalReports(owner);
    const cleared=memory.clear();
    const scheduled=reports.find(r=>r.scheduled);
    try { if(scheduled) localStorage.setItem(historyKey(owner),scheduled.id); } catch { /* current session only */ }
    setReports([]);setSelectedId('');setConfirmClear(false);setNotice('');
    setClearError(cleared?'':'本机存储不可用，无法确认复盘摘要已清除。');
  };
  const run = async (free=false) => {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError(''); setNotice(free?'正在核对持仓和行情…':'正在分析，请保持页面打开。');
    try {
      const result = await fetch('/api/ai', { method: 'POST', credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(235000),
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requestId: crypto.randomUUID(), mode: free?'preview':'short',
          news:free?false:news,preview:free,risk,...(!free&&memory.enabled&&memory.request?{memory:memory.request}:{}) }) });
      const data = await result.json();
      if (!result.ok) throw Error(data.error || '分析失败，请查看费用状态。');
      if (!alive.current) return;
      if (free) {
        if (data.research?.version!==4 || data.content) throw Error('策略计算服务版本已更新，请刷新后重试。');
        desk.accept(data.dayPlan);
        setPreview(data); setNotice(''); return;
      }
      setPreview(null);
      const next:AnalysisReport = data;
      if (dual) desk.accept(next.dayPlan);
      setSelectedId(''); setReports(rows => [next, ...rows].slice(0, 30));
      setStatus(s => s ? { ...s, budget: next.budget } : s); setNotice('已生成报告。');
      try { await saveLocalReport(owner, next); if (alive.current) setNotice('报告已保存在本机。'); }
      catch (e) { if (alive.current) setNotice(errorMessage(e)); }
    } catch (e) {
      if (alive.current) {
        setNotice('');
        if (free) { setError(errorMessage(e)); return; }
        try { const s = await api<Status>('ai'); if (alive.current) setStatus(s); } catch { if (alive.current) setStatus(null); }
        if (alive.current) setError(e instanceof Error && e.name === 'TimeoutError' ? '等待超时，费用可能仍待确认。请刷新费用状态，不要连续重试。' : errorMessage(e));
      }
    } finally { inFlight.current = false; if (alive.current) setBusy(false); }
  };
  const legacy = report ? isLegacyReport(report) : false;
  const oldSettings=report?.research && (report.dayPlan?.risk??report.trading?.riskSettings);
  const changed=oldSettings && (!dual || oldSettings.maxPositionPct!==Number(maxPosition) || oldSettings.maxLossPct!==Number(maxLoss) || oldSettings.reserveCash!==Number(reserve));
  const superseded=report?.dayPlan && desk.verdictAt>Date.parse(report.dayPlan.asOf);
  const stale = current && (superseded || changed || expiredReport === current.id || current.portfolioFingerprint !== fingerprint || Date.parse(current.expiresAt) <= Date.now());
  const reserved = status ? (news ? status.reserveNews : status.reserveBasic) : 0;
  const hasOutput=!!current || (dual&&!archive);
  return <section className={styles.page} aria-labelledby="ai-title">
    <header className={'page-intro '+styles.line}>
      <h1 id="ai-title">AI 分析</h1>
      {performance?<span className={styles.model}>仅模拟</span>:archive?<span className={styles.model}>保存在本机</span>:
        status?.configured&&<span className={styles.model} title="请求模型">{status.model}</span>}
    </header>
    <SectionNav label="分析分区" items={[['today','今日分析'],['strategies','策略表现'],['lab','策略实验室'],['archive','决策档案']]}
      value={view} onChange={setView}/>
    {performance && active && (masked?<section className="card empty"><p>策略表现已随隐私模式隐藏。</p></section>:
      <Suspense fallback={<p role="status">正在载入策略表现…</p>}><StrategyPerformance key={JSON.stringify([owner,accountRef])}
        lab={view==='lab'} owner={owner} account={accountRef} entries={accountRef?state.ledger:undefined} market={market}/></Suspense>)}
    {archive && masked && <section className="card empty"><p>决策档案已随隐私模式隐藏。</p></section>}
    <div hidden={performance||(archive&&masked)} className={hasOutput?styles.workspace:styles.start}>
      {archive && !masked && <div className={styles.shelf}>
        <section className="card" aria-label="本机报告">
          <div className={styles.line}><h2>本机报告</h2><small>{reports.length} / 30 份</small></div>
          {!historyReady?<p className={styles.note} role="status">正在读取本机报告…</p>:report?
            <div className={styles.selectWrap}>
              <select aria-label="本机历史" className={styles.selector} value={report.id}
                onChange={e=>{setSelectedId(e.target.value);setConfirmClear(false);}}>
                {reports.map(r=><option key={r.id} value={r.id}>{time(r.createdAt)} · {r.scheduled?'定时 · 两仓滚雪球':isLegacyReport(r)?'历史报告':r.research?'两仓滚雪球':'短线分析'}</option>)}
              </select>
            </div>:<p className={styles.note}>本机暂无报告。在「今日分析」生成报告后，可在此查看和下载。</p>}
          {report&&<p className={styles.note}>按北京时间排列。切换报告不会改变今日交易计划。</p>}
          {clearError&&<p role="alert" className="notice">{clearError}</p>}
          {historyReady && (reports.length>0||memory.result.rows.length>0) && <div className={styles.history}>
            {confirmClear?<><p className={styles.note}>删除本机报告和当前账户的决策摘要，保留费用记录。</p>
              <Button kind="secondary" disabled={busy} onClick={()=>{void clearHistory().catch(e=>setClearError(errorMessage(e)));}}>确认清除</Button>
              <button className="text-button" onClick={()=>setConfirmClear(false)}>取消</button></>
            :<button className="text-button" disabled={busy} onClick={()=>setConfirmClear(true)}>清除本机报告</button>}
          </div>}
        </section>
        <StrategyMemory memory={memory}/>
      </div>}
      <div hidden={archive} className={styles.controls}>
        <section className={'card '+styles.setup}>
          <div className={styles.line}>
            <strong>TQQQ</strong>
            <label className={styles.news}>参考新闻<input type="checkbox" checked={news} disabled={busy} onChange={e=>setNews(e.target.checked)}/></label>
          </div>
          <fieldset className={styles.strategies} disabled={busy}>
            <legend className="visually-hidden">买入方式</legend>
            {strategies.map(option=><label key={option.id}>
              <input type="radio" name="ai-strategy" value={option.id} checked={strategy===option.id}
                onChange={()=>{setStrategy(option.id);setPreview(null);setNotice('');}}/>
              <span>{option.name}</span>
            </label>)}
          </fieldset>
          <details className={styles.fold}>
            <summary><span>策略参数</span><span className={styles.meta}>{strategies.find(s=>s.id===strategy)?.detail}</span></summary>
            {dual?<>
              <p className={styles.note}>10% 底仓长持，90% 分五档低接。上涨 16% 后启动移动止盈，从高点回落 3% 时复核卖出。</p>
              <p className={styles.note}>{brokerOnly?'嘉信成交按买入时间分组，最早买入的约一成持股作为底仓。':'成交备注可写 [底仓] 或 [1档] 至 [5档]。未标注时按最早买入的约一成持股估算底仓。'}</p>
            </>:<p className={styles.note}>
              {strategy==='staged'?'每持有 3 批，下一批跌幅增加 1 个百分点。':''}
              每日最多一批，保留至少 {STANDARD_RULE.reserve}% 现金。次日起反弹 {STANDARD_RULE.rebound}% 时复核卖出。
            </p>}
            {!masked && <div className={styles.settings} onChange={()=>{setPreview(null);setNotice('');}}>
              <Field label="仓位上限 (%)" value={maxPosition} min={1} max={100} disabled={busy} onChange={e=>setMaxPosition(e.target.value)}/>
              <Field label="回撤参考 (%)" value={maxLoss} min={0.1} max={30} disabled={busy} onChange={e=>setMaxLoss(e.target.value)}/>
              <Field label="保留现金 (USD)" value={reserve} disabled={busy} onChange={e=>setReserve(e.target.value)}/>
            </div>}
            <p className={styles.note}>回撤参考仅用于限制新增仓位。</p>
          </details>
          {error && <p className="notice" role="alert">{error}</p>}
          {status && !status.configured && <p className="notice">AI 服务暂未配置完成。</p>}
          {status?.configured && status.budget.remaining<reserved && <p className="notice">本月应用预算不足。</p>}
          {masked && <p className={styles.note}>显示金额后可调整参数、计算策略或手动生成分析。</p>}
          {!masked&&memory.request&&<p className={styles.note}>
            {memory.enabled?'手动分析将附带复盘计数。':'手动分析未附带复盘计数。'}
            <button type="button" className="text-button" onClick={()=>{setView('archive');window.scrollTo({top:0});}}>查看决策档案</button>
          </p>}
          <div className={styles.buttons}>
            {dual && <Button kind="secondary" disabled={busy||!validRisk||masked} onClick={()=>void run(true)}>策略计算</Button>}
            <Button kind="primary" onClick={()=>void run()} disabled={masked||busy||loading||!validRisk||!status?.configured||status.budget.remaining<reserved}>
              <Icon name="spark" size={17}/>{busy?'计算中…':'生成分析'}
            </Button>
          </div>
          {status?.configured && <p className={styles.priceNote}>{dual?'策略计算按预设规则运行，不调用 AI。':''}生成分析预留 {compactMoney(reserved)}，按实际用量结算</p>}
        </section>
        {notice && <p className={styles.status} role="status" aria-live="polite">{notice}</p>}
        <Usage status={status} dual={dual} news={news} busy={busy} refresh={refresh}/>
      </div>
      {hasOutput && <div className={styles.output}>
        {!archive && dual && <DayPlanCard desk={desk} masked={masked} fingerprint={fingerprint} risk={risk} previewId={preview?.id}/>}
        {!masked && current?.intraday && !stale && <MinuteEvidence data={current.intraday}/>}
        {!archive && !masked && (!current || stale) && dual && desk.today?.plan.intraday && <MinuteEvidence archived={invalid} data={desk.today.plan.intraday}/>}
        {preview && <>
          <div className="section-heading">
            <h2>策略计算结果</h2>
            <button className="text-button" onClick={()=>{setPreview(null);setNotice('');}}>{selected?'返回报告':'关闭结果'}</button>
          </div>
          {masked?<p>隐私模式已隐藏策略计算结果。</p>:stale?<p className="notice">持仓已变化或结果已过期，请重新计算。</p>:<>
            <p className={styles.stamp}>报价 {time(preview.quoteAt)} · 北京时间</p>
            <ResearchPanel key={preview.id} plan={preview.research}/>
          </>}
        </>}
        {report && <>
          <div className="section-heading">
            <h2>{report.scheduled?'定时分析报告':'分析报告'}</h2>
            <button className="text-button" disabled={masked} onClick={()=>downloadReport(report)}>下载</button>
          </div>
          <details className={styles.usage}>
            <summary><span>{time(report.createdAt)} 北京</span><span>{money(report.cost)}</span></summary>
            <p className={styles.note}>{report.model} · 输入 {report.inputTokens} / 输出 {report.outputTokens} token{report.searches?' · 检索 '+report.searches+' 次':''}</p>
          </details>
          {report.memoryUsed&&!masked&&<p className={styles.note}>本次手动分析已参考本机决策统计。</p>}
          {stale && <p className="notice">{superseded?'已有更新的 AI 复核，此报告仅供回看。':'报告已过期或持仓参数有变化，请重新分析。'}</p>}
          {!masked && stale && report.intraday && <details className={styles.fold}><summary>历史盘中信号</summary><MinuteEvidence data={report.intraday}/></details>}
          {masked?<div className="card empty"><p>报告包含持仓金额，已随隐私模式隐藏。</p></div>
            :<ReportBody report={report} stale={!!stale} legacy={legacy}/>}
        </>}
      </div>}
    </div>
  </section>;
});
