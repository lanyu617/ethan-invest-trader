'use client';
import { useEffect, useRef, useState } from 'react';
import type { AppState } from '../core';
import { MODE_LABELS, portfolioFingerprint, type AnalysisMode, type AnalysisReport, type Budget } from '../ai/types';
import { clearLocalReports, downloadReport, localReports, saveLocalReport } from '../ai/local-reports';
import { api, errorMessage } from '../lib/client-api';
import { Button, Field, Icon } from './ui';

interface Status { configured: boolean; model: string; budget: Budget; reserveBasic: number; reserveNews: number }
const money = (micros: number) => '$' + (micros / 1e6).toFixed(4);
const usd = (n: number | null) => n === null ? '待补全' : n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const time = (at: string) => new Date(at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
const verdicts = { observe: '先观察', consider: '有条件考虑', avoid: '暂不适合' };
export function AiAnalysis({ state, owner }: { state: AppState; owner: string }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  const [mode, setMode] = useState<AnalysisMode>('compare'); const [news, setNews] = useState(false);
  const [maxPosition, setMaxPosition] = useState('30'); const [maxLoss, setMaxLoss] = useState('2'); const [reserve, setReserve] = useState('0');
  const [busy, setBusy] = useState(false); const [loading, setLoading] = useState(true);
  const [reports, setReports] = useState<AnalysisReport[]>([]); const [report, setReport] = useState<AnalysisReport | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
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
  const run = async () => {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError(''); setNotice('正在分析，请保持页面打开。');
    try {
      const result = await fetch('/api/ai', { method: 'POST', credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(235000),
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requestId: crypto.randomUUID(), mode, news, risk: { maxPositionPct: Number(maxPosition), maxLossPct: Number(maxLoss), reserveCash: Number(reserve) } }) });
      const data = await result.json();
      if (!result.ok) throw Error(data.error || '分析失败，请查看费用状态。');
      if (!alive.current) return;
      const next = data as AnalysisReport;
      setReport(next); setReports(rows => [next, ...rows].slice(0, 30));
      setStatus(s => s ? { ...s, budget: next.budget } : s); setNotice('已生成报告。');
      try { await saveLocalReport(owner, next); if (alive.current) setNotice('报告已保存在本机。'); }
      catch (e) { if (alive.current) setNotice(errorMessage(e)); }
    } catch (e) {
      if (alive.current) {
        setNotice('');
        try { const s = await api<Status>('ai'); if (alive.current) setStatus(s); } catch { if (alive.current) setStatus(null); }
        if (alive.current) setError(e instanceof Error && e.name === 'TimeoutError' ? '等待超时，费用可能仍待确认。请刷新费用状态，不要连续重试。' : errorMessage(e));
      }
    } finally { inFlight.current = false; if (alive.current) setBusy(false); }
  };
  const masked = state.preferences.mask;
  const stale = report && (report.portfolioFingerprint !== portfolioFingerprint(state) || Date.parse(report.expiresAt) < Date.now());
  const validRisk = maxPosition !== '' && maxLoss !== '' && reserve !== '' && Number(maxPosition) >= 1 && Number(maxPosition) <= 100 && Number(maxLoss) >= 0.1 && Number(maxLoss) <= 30 && Number(reserve) >= 0 && Number(reserve) <= 1e9;
  const reserved = news ? status?.reserveNews ?? 9000000 : status?.reserveBasic ?? 200000;
  return <section className="ai-page" aria-labelledby="ai-title">
    <header className="page-intro"><div className="eyebrow">RESEARCH DESK</div><h1 id="ai-title">AI 分析</h1><p>持仓 · 市场 · 下一步</p></header>
    <div className="card ai-budget"><div className="between"><span className="label">本月预算</span><button className="text-button" onClick={() => void refresh()} disabled={busy}>刷新费用</button></div>
      <div className="ai-budget-value num">{status ? money(status.budget.spent) : '—'} <small>/ $100</small></div>
      <div className="between small"><span>可用 {status ? money(status.budget.remaining) : '—'}</span><span>预留 {status ? money(status.budget.reserved) : '—'}</span></div>
      <p className="section-note">{status?.budget.month ?? '北京时间自然月'} · 留出 $1 安全余量<br/>应用预算，非 OpenAI 赠送额度余额。费用按用量估算。</p>
    </div>
    <div className="ai-mode" aria-label="分析方向">{Object.entries(MODE_LABELS).map(([key, label]) => <button key={key} aria-pressed={mode === key} disabled={busy} onClick={() => setMode(key as AnalysisMode)}>{label}</button>)}</div>
    <details className="card ai-options"><summary>风险与数据设置</summary><div className="ai-fields">
      <Field label="TQQQ 仓位上限（%）" value={maxPosition} min={1} max={100} disabled={busy} onChange={e => setMaxPosition(e.target.value)}/>
      <Field label="单次风险预算（账户 %）" value={maxLoss} min={0.1} max={30} disabled={busy} onChange={e => setMaxLoss(e.target.value)}/>
      <Field label="保留现金（USD）" value={reserve} disabled={busy} onChange={e => setReserve(e.target.value)}/>
    </div><label className="ai-toggle"><input type="checkbox" checked={news} disabled={busy} onChange={e => setNews(e.target.checked)}/>检索近期新闻与事件</label><p className="section-note">默认值可调整；风险预算不是止损保证。</p></details>
    {error && <p className="notice" role="alert">{error}</p>}
    {status && !status.configured && <p className="notice">服务端尚未设置 AI 密钥。</p>}
    <Button kind="primary full" onClick={() => void run()} disabled={busy || loading || !validRisk || !status?.configured || status.budget.remaining < reserved}><Icon name="spark"/>{busy ? '正在分析…' : '生成分析'}</Button>
    <p className="section-note">单次临时预留 {money(reserved)}，完成后按用量结算。{news ? '包含联网检索。' : '本次不检索新闻。'}<br/>报告仅保存在本机，最多 30 份；清理浏览器数据会删除报告。</p>
    <p className="small" role="status" aria-live="polite">{notice}</p>
    {report && <>
      <div className="section-heading"><h2>分析报告</h2><button className="text-button" disabled={masked} onClick={() => downloadReport(report)}>下载</button></div>
      {reports.length > 1 && <label className="field"><span>本机历史</span><select value={report.id} onChange={e => setReport(reports.find(r => r.id === e.target.value) ?? null)}>{reports.map(r => <option key={r.id} value={r.id}>{time(r.createdAt)} · {MODE_LABELS[r.mode]}</option>)}</select></label>}
      <p className="section-note">{time(report.createdAt)} · {report.model}<br/>本次 {money(report.cost)} · 输入 {report.inputTokens.toLocaleString()} / 输出 {report.outputTokens.toLocaleString()} tokens</p>
      {stale && <p className="notice">持仓已变化或报告超过 12 小时，请重新分析。</p>}
      {masked ? <div className="card empty"><p>报告包含持仓金额，已随隐私模式隐藏。</p></div> : <article className="ai-report">
        <div className="card"><div className="eyebrow">{report.content.regime}</div><h2>{report.content.summary}</h2><p>{report.content.portfolio}</p><div className="ai-summary-values"><span>现金 <strong>{usd(report.snapshot.cash)}</strong></span><span>新增买入上限 <strong>{usd(report.snapshot.maxAdditionalBuy)}</strong></span></div><small>金额上限由现金和仓位约束计算，并非建议买入金额。</small></div>
        <div className="card"><h3>判断依据</h3><ul>{report.content.evidence.map((t, i) => <li key={i}>{t}</li>)}</ul></div>
        {report.content.strategies.map(s => <div className="card ai-strategy" key={s.kind}><div className="between"><h3>{MODE_LABELS[s.kind]}</h3><span className="ai-verdict">{verdicts[s.verdict]}</span></div><p>{s.reason}</p><dl><dt>触发条件</dt><dd>{s.trigger}</dd><dt>退出条件</dt><dd>{s.exit}</dd><dt>何时失效</dt><dd>{s.invalidation}</dd></dl></div>)}
        <div className="card"><h3>下一步</h3><p>{report.content.nextStep}</p></div>
        <details className="card"><summary>风险与数据边界</summary><ul>{[...report.content.risks, ...report.limitations].map((t, i) => <li key={i}>{t}</li>)}</ul><p className="section-note">行情时间：{time(report.quoteAt)}<br/>条件式分析，不自动下单；尚未进行策略回测。</p></details>
        {report.sources.length > 0 && <details className="card"><summary>新闻来源</summary><ul>{report.sources.map((s, i) => <li key={i}><a href={s.url} target="_blank" rel="noopener noreferrer">{s.title}</a></li>)}</ul></details>}
      </article>}
    </>}
    {status && status.budget.recent.length > 0 && <details className="card ai-costs"><summary>最近费用记录</summary>{status.budget.recent.map(r => <div className="info-row" key={r.id}><span>{time(r.at)}<br/>{({ complete: '已完成', failed: '未完成', pending: '进行中', uncertain: '费用待确认' } as Record<string, string>)[r.status]}</span><span>{money(r.amount)}{['pending', 'uncertain'].includes(r.status) ? ' 预留' : ''}</span></div>)}</details>}
    {reports.length > 0 && <div className="ai-clear">{confirmClear ? <><p className="small">仅删除本机报告，费用记录保留。</p><Button kind="secondary" onClick={() => { void clearLocalReports(owner).then(() => { setReports([]); setReport(null); setConfirmClear(false); }).catch(e => setError(errorMessage(e))); }}>确认清除</Button><button className="text-button" onClick={() => setConfirmClear(false)}>取消</button></> : <button className="text-button" onClick={() => setConfirmClear(true)}>清除本机报告</button>}</div>}
  </section>;
}
