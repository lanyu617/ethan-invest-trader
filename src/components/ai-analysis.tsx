'use client';
import { useEffect, useRef, useState } from 'react';
import type { AppState } from '../core';
import { DEFAULT_RISK_SETTINGS, isLegacyReport, portfolioFingerprint, type AnalysisReport, type Budget } from '../ai/types';
import { ACTION_LABELS } from '../ai/plan';
import { MAX_LOTS, STANDARD_RULE } from '../ai/snowball';
import { clearLocalReports, downloadReport, localReports, saveLocalReport } from '../ai/local-reports';
import { api, errorMessage } from '../lib/client-api';
import { Button, Field, Icon } from './ui';
import type { ResearchPreview } from '../ai/types';
import { ResearchPanel } from './research-panel';

interface Status { configured: boolean; model: string; budget: Budget; reserveBasic: number; reserveNews: number }
const money = (micros: number) => '$' + (micros / 1e6).toFixed(4);
const usd = (n: number | null) => n === null ? '待补全' : n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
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
    <div className="ai-summary-values">
      <span>上日收盘 <strong>{usd(cycle.priorClose)}</strong></span>
      {cycle.limit!==null && <span>本日观察价 <strong>{usd(cycle.limit)}</strong></span>}
      <span>保留现金 <strong>{usd(cycle.reserve)}</strong></span>
      <span>可用于滚动 <strong>{usd(cycle.availableCash)}</strong></span>
    </div>
    <p className="section-note">最多 {MAX_LOTS} 批，每日限买一批。{cycle.boughtToday ? '今日已买入。' : '剩余 '+cycle.slots+' 个批次名额。'}卖出资金次日再用。</p>
    {!!lots?.length && <details open={lots.length<=5}>
      <summary>持仓批次与反弹目标</summary>
      {lots.map((lot,i)=>{
        const reached = quote != null && quote >= lot.target;
        const status = !lot.eligible ? '次日起评估' : !lot.whole ? '碎股待核对' : reached ? '已到目标' : '等待反弹';
        return <div className="info-row" key={i}>
          <span>{lot.day}<br/><small>买入 {usd(lot.price)} · {+lot.shares.toFixed(6)} 股</small></span>
          <span>{usd(lot.target)}<br/><small>{status}</small></span>
        </div>;
      })}
      <p className="section-note">日期按美东交易日。已卖股数按低成本优先匹配，拆股已折算。目标价按成交价估算，核对券商批次及费用后再决定。</p>
    </details>}
  </div>;
}
export function AiAnalysis({ state, owner }: { state: AppState; owner: string }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  const [news, setNews] = useState(true);
  const [strategy, setStrategy] = useState('research');
  const dual=strategy==='research';
  const [preview,setPreview]=useState<ResearchPreview|null>(null);
  const [maxPosition, setMaxPosition] = useState(String(DEFAULT_RISK_SETTINGS.maxPositionPct)); const [maxLoss, setMaxLoss] = useState(String(DEFAULT_RISK_SETTINGS.maxLossPct)); const [reserve, setReserve] = useState(String(DEFAULT_RISK_SETTINGS.reserveCash));
  const [busy, setBusy] = useState(false); const [loading, setLoading] = useState(true);
  const [reports, setReports] = useState<AnalysisReport[]>([]); const [selected, setReport] = useState<AnalysisReport | null>(null);
  const report=preview?null:selected;
  const current=preview??report;
  const [confirmClear, setConfirmClear] = useState(false);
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
    void localReports(owner).then(rows => { if (alive.current) { setReports(rows); setReport(rows[0] ?? null); } }).catch(e => { if (alive.current) setNotice(errorMessage(e)); });
    return () => { alive.current = false; };
    // The private workspace remounts after logout; reports are never read before login.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [owner]);
  const run = async (free=false) => {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError(''); setNotice(free?'正在核对账本和行情…':'正在分析，请保持页面打开。');
    try {
      const result = await fetch('/api/ai', { method: 'POST', credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(235000),
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requestId: crypto.randomUUID(), mode: free?'preview':'short',
          news:free?false:news,preview:free,risk: { maxPositionPct: Number(maxPosition), maxLossPct: Number(maxLoss),
            reserveCash: Number(reserve), ...(dual?{research:true}:{staged:strategy==='staged'}) } }) });
      const data = await result.json();
      if (!result.ok) throw Error(data.error || '分析失败，请查看费用状态。');
      if (!alive.current) return;
      if (free) {
        if (data.research?.version!==4 || data.content) throw Error('试算服务版本已更新，请刷新后重试。');
        setPreview(data); setNotice('已完成规则试算，未调用 AI。'); return;
      }
      setPreview(null);
      const next = data as AnalysisReport;
      setReport(next); setReports(rows => [next, ...rows].slice(0, 30));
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
  const masked = state.preferences.mask;
  const legacy = report ? isLegacyReport(report) : false;
  const oldSettings=report?.research && report.trading?.riskSettings;
  const changed=oldSettings && (!dual || oldSettings.maxPositionPct!==Number(maxPosition) || oldSettings.maxLossPct!==Number(maxLoss) || oldSettings.reserveCash!==Number(reserve));
  const stale = current && (changed || expiredReport === current.id || current.portfolioFingerprint !== portfolioFingerprint(state) || Date.parse(current.expiresAt) <= Date.now());
  const validRisk = maxPosition !== '' && maxLoss !== '' && reserve !== '' && Number(maxPosition) >= 1 && Number(maxPosition) <= 100 && Number(maxLoss) >= 0.1 && Number(maxLoss) <= 30 && Number(reserve) >= 0 && Number(reserve) <= 1e9;
  const reserved = news ? status?.reserveNews ?? 9000000 : status?.reserveBasic ?? 200000;
  return <section className="ai-page" aria-labelledby="ai-title">
    <header className="page-intro"><div className="eyebrow">RESEARCH DESK</div><h1 id="ai-title">AI 分析</h1><p>TQQQ 滚雪球 · 分批低接与止盈复核</p></header>
    <div className="card ai-budget"><div className="between"><span className="label">本月预算</span><button className="text-button" onClick={() => void refresh()} disabled={busy}>刷新费用</button></div>
      <div className="ai-budget-value num">{status ? money(status.budget.spent) : '—'} <small>/ $100</small></div>
      <div className="between small"><span>可用 {status ? money(status.budget.remaining) : '—'}</span><span>预留 {status ? money(status.budget.reserved) : '—'}</span></div>
      {/* 应用名义预算 $100，保留 $1 计费余量，不读取 OpenAI 赠送额度。 */}
      <p className="section-note">{status?.budget.month ?? '北京时间自然月'} · 应用预算 · 费用估算</p>
    </div>
    <div className="card">
      <label className="field"><span>买入方式</span>
        <select disabled={busy} value={strategy} onChange={e=>{setStrategy(e.target.value);setPreview(null);setNotice('');}}>
          <option value="research">两仓滚雪球 · 五档低接与移动止盈</option>
          <option value="fixed">固定跌幅 · 昨收下方 3%</option>
          <option value="staged">逐级低接 · 3% 至 6%</option>
        </select>
      </label>
      {dual?<><p className="section-note">初始 10% 长持，90% 分五档滚动。跌幅按波动调整，涨 16% 激活后跟踪高点回落 3%。</p>
        <details><summary>如何区分底仓和滚动仓</summary><p className="section-note">在买卖记录备注中写 [底仓] 或 [1档] 到 [5档]。旧账按最早持仓优先估算约一成底仓。请核对归属、券商已交收购买力及未成交委托。</p></details></>
        :<p className="section-note">{strategy==='staged'?'每持有 3 批，下一批要求的跌幅增加 1 个百分点。':''}每日最多买一批，每批上限为净值的 {STANDARD_RULE.fraction}%，至少保留 {STANDARD_RULE.reserve}% 现金。次日起每批反弹 {STANDARD_RULE.rebound}% 时复核卖出。</p>}
    </div>
    <details className="card ai-options"><summary>仓位、回撤与市场信息</summary><div className="ai-fields" onChange={()=>{setPreview(null);setNotice('');}}>
      <Field label="TQQQ 仓位上限（%）" value={maxPosition} min={1} max={100} disabled={busy} onChange={e => setMaxPosition(e.target.value)}/>
      <Field label="场景回撤参考（账户 %）" value={maxLoss} min={0.1} max={30} disabled={busy} onChange={e => setMaxLoss(e.target.value)}/>
      <Field label="保留现金（USD）" value={reserve} disabled={busy} onChange={e => setReserve(e.target.value)}/>
    </div><label className="ai-toggle"><input type="checkbox" checked={news} disabled={busy} onChange={e => setNews(e.target.checked)}/>检索宏观背景、新闻与事件</label><p className="section-note">回撤参考用于加仓测算，不是自动卖出线。</p></details>
    {error && <p className="notice" role="alert">{error}</p>}
    {status && !status.configured && <p className="notice">服务端尚未设置 AI 密钥。</p>}
    {dual && <><Button kind="secondary full" disabled={busy||!validRisk||masked} onClick={()=>void run(true)}>策略试算 · 0 token</Button>
      <p className="section-note">{masked?'退出隐私模式后可查看试算。':'只读取已保存账本和行情。休市时显示观察价，试算不会生成付费报告。'}</p></>}
    <Button kind="primary full" onClick={() => void run()} disabled={busy || loading || !validRisk || !status?.configured || status.budget.remaining < reserved}><Icon name="spark"/>{busy ? '正在分析…' : '生成分析'}</Button>
    <p className="section-note">单次临时预留 {money(reserved)}，完成后按用量结算。{news ? '包含联网检索。' : '本次不检索新闻。'}<br/>
      {dual && <>三标的示例的解读输入约 {news?'4,300 token，另计新闻检索调用':'3,500 token'}。输出按实际用量计费。<br/></>}
      报告仅保存在本机，最多 30 份。清理浏览器数据会删除报告。</p>
    <p className="small" role="status" aria-live="polite">{notice}</p>
    {preview && <><div className="section-heading"><h2>策略试算</h2>
      <button className="text-button" onClick={()=>{setPreview(null);setNotice('');}}>{selected?'返回报告':'关闭试算'}</button></div>
      {masked?<p>试算已随隐私模式隐藏。</p>:stale?<p className="notice">试算已过期或持仓已变化，请重新试算。</p>:<>
        <p className="section-note">报价时间 {time(preview.quoteAt)} · 北京时间</p>
        <ResearchPanel key={preview.id} plan={preview.research}/></>}
    </>}
    {report && <>
      <div className="section-heading"><h2>分析报告</h2><button className="text-button" disabled={masked} onClick={() => downloadReport(report)}>下载</button></div>
      {reports.length > 1 && <label className="field"><span>本机历史</span><select value={report.id} onChange={e => setReport(reports.find(r => r.id === e.target.value) ?? null)}>{reports.map(r => <option key={r.id} value={r.id}>{time(r.createdAt)} · {isLegacyReport(r) ? '历史报告' : '短线分析'}</option>)}</select></label>}
      <p className="section-note">{time(report.createdAt)} · {report.model}<br/>本次 {money(report.cost)} · 输入 {report.inputTokens} / 输出 {report.outputTokens} token{report.searches?' · 检索 '+report.searches+' 次':''}</p>
      {stale && <p className="notice">持仓、参数已变化或报告已过有效期，请重新分析。</p>}
      {masked ? <div className="card empty"><p>报告包含持仓金额，已随隐私模式隐藏。</p></div> : <article className="ai-report">
        {report.plan && <div className="card ai-strategy"><div className="eyebrow">{stale?'历史行动':'当前行动'}</div><h2>{report.plan.cycle && report.plan.action==='conditional_buy' && !report.trading?.ideas.buy.shares?'先观察 · 本次暂缓新增':ACTION_LABELS[report.plan.action]}</h2>
          <p>{report.plan.reasons.join('；') || '先在券商核对报价和交易成本，再评估条件是否满足。'}</p>
          <div className="ai-summary-values"><span>新增整股测算上限 <strong>{report.plan.maxShares} 股</strong></span><span>剩余风险额度 <strong>{usd(report.plan.remainingRisk)}</strong></span><span>超出自设仓位上限 <strong>{usd(report.plan.excessPosition)}</strong></span></div>
          <details><summary>测算依据</summary><dl><dt>参考价格 / 风险参考价</dt><dd>{usd(report.plan.entry)} / {usd(report.plan.stop)}</dd><dt>回撤参考额 / 当前场景损失</dt><dd>{usd(report.plan.riskBudget)} / {usd(report.plan.existingRisk)}</dd><dt>观察期限</dt><dd>{report.plan.horizonSessions} 个交易日；报价变化后重新测算</dd></dl><ul>{report.plan.assumptions.map(t=><li key={t}>{t}</li>)}</ul><p className="section-note">报价：{time(report.plan.quoteAt)}<br/>完整日线：{report.plan.dailyAt?time(report.plan.dailyAt):'缺失'} </p></details>
        </div>}
        {report.research && !stale && <ResearchPanel key={report.id} plan={report.research}/>}
        {report.trading?.ideas && !report.research && !stale && <div className="card"><h3>TQQQ 条件式买卖建议</h3>
          {(['buy', 'sell'] as const).map(side => {
            const idea = report.trading!.ideas[side];
            return <div key={side}><div className="info-row"><strong>{side === 'buy' ? '买入' : '卖出'}</strong>
              <span>{idea.price === null ? '暂缓 · 0 股' : `${usd(idea.price)} / 股 · ${idea.shares} 股`}</span></div>
              <p className="section-note">{idea.condition}</p></div>;
          })}
        </div>}
        {!stale && <CycleSummary report={report}/>}
        {!report.plan?.cycle && !report.research && <p className="section-note">历史报告沿用原策略，重新分析可查看滚动批次。</p>}
        {report.trading && <div className="card"><h3>仓位与回撤场景</h3><p>当前 TQQQ 仓位 {report.trading.currentPositionPct === null ? '待补全' : report.trading.currentPositionPct.toFixed(1) + '%'} · 自设上限 {report.trading.riskSettings.maxPositionPct}% · 回撤参考 {report.trading.riskSettings.maxLossPct}%</p>{/* 保持其他持仓不变，比较不同目标仓位下的全账户压力损失。 */}{report.trading.scenarios.map(s => <div className="info-row" key={s.targetPct}><span>目标 {s.targetPct}%<br/><small>现金约束后 {s.actualPct === null ? '待补全' : s.actualPct.toFixed(1) + '%'}</small></span><span>{usd(s.loss)}<br/><small>{s.lossPct === null ? '数据不足' : s.lossPct.toFixed(1) + '% · ' + (s.withinRisk ? '参考范围内' : '超过参考线')}</small><br/><small>{s.canAddNow ? '可进一步核对加仓条件' : '仅场景比较'}</small></span></div>)}{/* 回撤参考只限制新增仓位，不触发自动卖出。 */}<details><summary>场景假设</summary><ul>{report.trading.assumptions.map(t => <li key={t}>{t}</li>)}</ul></details></div>}
        {legacy && <p className="notice">旧版报告仅展示短线部分，请重新生成完整短线分析。下载可保留原报告。</p>}
        {!legacy && <>
        <div className="card"><div className="eyebrow">市场背景与形势</div><h2>{report.content.summary}</h2><p>{report.content.regime}</p><h3>持仓与仓位管理</h3><p>{report.content.portfolio}</p><div className="ai-summary-values"><span>现金 <strong>{usd(report.snapshot.cash)}</strong></span><span>新增买入上限 <strong>{usd(report.snapshot.maxAdditionalBuy)}</strong></span></div>{/* 新增买入上限受现金、仓位和风险场景共同约束。 */}</div>
        <div className="card"><h3>判断依据</h3><ul>{report.content.evidence.map((t, i) => { const source=report.evidenceSources?.find(s=>s.id===report.content.evidenceRefs?.[i]);return <li key={i}>{t}{source&&<small className="evidence-source"><br/>{source.url?<a href={source.url} target="_blank" rel="noopener noreferrer">{source.title}</a>:source.title} · {source.id.startsWith('NEWS_')?'检索时间：':''}{time(source.at)}</small>}</li>;})}</ul></div>
        </>}
        {report.content.strategies.filter(s => s.kind === 'short').map(s => <div className="card ai-strategy" key={s.kind}><div className="between"><h3>短线方案</h3><span className="ai-verdict">{verdicts[s.verdict]}</span></div><p>{s.reason}</p><dl><dt>买入条件</dt><dd>{s.trigger}</dd><dt>卖出与资金回收</dt><dd>{s.exit}</dd><dt>何时失效</dt><dd>{s.invalidation}</dd></dl></div>)}
        {!legacy && <div className="card"><h3>下一步</h3><p>{report.content.nextStep}</p></div>}
        <details className="card"><summary>风险与数据边界</summary><ul>{[...(legacy ? [] : report.content.risks), ...report.limitations].map((t, i) => <li key={i}>{t}</li>)}</ul><p className="section-note">行情时间：{time(report.quoteAt)} </p></details>
        {!!report.events?.length && <details className="card"><summary>市场事件</summary>{report.events.map((e,i)=><div key={i}><p><a href={e.url} target="_blank" rel="noopener noreferrer">{e.title}</a></p><small>发布：{e.publishedAt?time(e.publishedAt):'未核实'}<br/>事件：{e.eventAt?time(e.eventAt):'未核实'}</small></div>)}{/* 搜索来源不等同于事实核验；保留原文链接与事件时间供核对。 */}</details>}
        {report.sources.length > 0 && <details className="card"><summary>新闻来源</summary><ul>{report.sources.map((s, i) => <li key={i}><a href={s.url} target="_blank" rel="noopener noreferrer">{s.title}</a></li>)}</ul></details>}
      </article>}
    </>}
    {status && status.budget.recent.length > 0 && <details className="card ai-costs"><summary>最近费用记录</summary>{status.budget.recent.map(r => <div className="info-row" key={r.id}><span>{time(r.at)}<br/>{({ complete: '已完成', failed: '未完成', pending: '进行中', uncertain: '费用待确认' } as Record<string, string>)[r.status]}</span><span>{money(r.amount)}{['pending', 'uncertain'].includes(r.status) ? ' 预留' : ''}</span></div>)}</details>}
    {reports.length > 0 && <div className="ai-clear">{confirmClear ? <><p className="small">仅删除本机报告，费用记录保留。</p><Button kind="secondary" onClick={() => { void clearLocalReports(owner).then(() => { setReports([]); setReport(null); setConfirmClear(false); }).catch(e => setError(errorMessage(e))); }}>确认清除</Button><button className="text-button" onClick={() => setConfirmClear(false)}>取消</button></> : <button className="text-button" onClick={() => setConfirmClear(true)}>清除本机报告</button>}</div>}
  </section>;
}
