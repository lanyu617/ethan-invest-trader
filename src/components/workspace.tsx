'use client';
import { mergedPrices } from '../hooks/use-broker-stream';
import { authorizationClock } from '../lib/account-risk';
import { useEffect, useMemo, useRef, useState } from 'react';
import { decodeState, freshState, type AppState } from '../core';
import { LEGACY_KEY, useWorkspace, type WorkspaceModel } from '../hooks/use-workspace';
import { usePwa } from '../hooks/use-pwa';
import { useLivePrices } from '../hooks/use-live-prices';
import { applyPrices, brokerPortfolio } from '../lib/broker-portfolio';
import { LiveQuotes } from './portfolio/live-quotes';
import { useSchwab } from '../hooks/use-schwab';
import { errorMessage } from '../lib/client-api';
import { Login } from './login';
import { Modal } from './modal';
import { Button, Icon } from './ui';
import { MarkForm, SaveForm, StrategyForm, TradeForm } from './forms';
import { Overview } from './portfolio/overview';
import { Transactions } from './portfolio/transactions';
import { Performance, useJournalDraft } from './portfolio/performance';
import { Quote } from './portfolio/shared';
import { Settings } from './settings';
import { BrandMark } from './brand-mark';
import { AiAnalysis, type PlanSummary } from './ai-analysis';
import { DailyBrief } from './portfolio/daily-brief';
import { PageMemory } from '../hooks/use-page-state';
import { useExecutions } from '../hooks/use-executions';
import { useHomeLayout } from './home-layout';
import { IntradayCurve } from './intraday-curve';
import { ExecutionArchive } from './execution-archive';
import { currentSymbols } from '../lib/market-pages';
import { defaultFilters } from '../lib/portfolio-report';
import { MarketRecovery } from './market-recovery';

type Page = 'decision' | 'holdings' | 'review' | 'analysis' | 'settings';
type Dialog = { kind: 'trade'; id?: string } | { kind: 'mark' | 'strategy' | 'privacy' | 'install' | 'reset' } | { kind: 'delete'; id: string } | { kind: 'restore'; state: AppState; legacy?: boolean };
const tabs: [Page, string, string][] = [['decision', 'dashboard', '总览'], ['holdings', 'wallet', '成交'], ['review', 'chart', '收益'], ['analysis', 'spark', 'AI 分析'], ['settings', 'settings', '设置']];

export function Workspace() {
  const model = useWorkspace(); const pwa = usePwa();
  // Keep the request until login completes, including clicks on an existing locked tab.
  const [requestedPage, setRequestedPage] = useState<Page|'alerts'|null>(null);
  const alertId=useRef('');
  useEffect(() => {
    const view=new URLSearchParams(window.location.search).get('view');
    if (view==='analysis'||view==='settings'||view==='alerts') setRequestedPage(view);
    const worker = navigator.serviceWorker;
    const receive = (event: MessageEvent) => {
      if (worker.controller && event.source === worker.controller && event.data?.type === 'OPEN_ANALYSIS') setRequestedPage('analysis');
      if(worker.controller && event.source===worker.controller && event.data?.type==='OPEN_SETTINGS') setRequestedPage('settings');
      if(worker.controller && event.source===worker.controller && event.data?.type==='OPEN_ALERTS'){
        alertId.current=typeof event.data.eventId==='string'?event.data.eventId:'';
        setRequestedPage('alerts');
      }
    };
    worker?.addEventListener('message', receive);
    return () => worker?.removeEventListener('message', receive);
  }, []);
  if (model.loading) return <main id="main" className="loading-shell"><BrandMark/><h1>ETHAN</h1><p>正在载入…</p></main>;
  return <>{pwa.waiting && <div className="update-banner">发现新版本 <button className="text-button" onClick={pwa.update}>立即更新</button></div>}{model.user ? <PrivateWorkspace model={model} pwa={pwa} alertId={alertId} requestedPage={requestedPage} setRequestedPage={setRequestedPage}/> : <Login message={model.message} onLogin={model.login}/>}</>;
}
function PrivateWorkspace({ model, pwa, requestedPage, setRequestedPage,alertId }: {
  model: WorkspaceModel; pwa: ReturnType<typeof usePwa>; requestedPage: Page|'alerts'|null; setRequestedPage: (open: Page|null) => void;
  alertId:React.MutableRefObject<string>;
}) {
  const [page, changePage] = useState<Page>('decision'); const [dialog, setDialog] = useState<Dialog | null>(null);
  const [settingsSection,selectSettings]=useState('account');
  const [ledgerVersion,resetLedger]=useState(0);
  const home=useHomeLayout(model.user!.username);
  const schwab = useSchwab();
  const journal=useJournalDraft(model.state.reviewNote);
  const [summary,setSummary]=useState<PlanSummary>();
  const [jump,setJump]=useState<{target:'plan'|'strategies'}|null>(null);
  const managed = model.brokerOnly || process.env.NODE_ENV === 'production' || !!schwab.view?.snapshot || schwab.view?.status === 'connected';
  // A quote update alone does not change the ledger, account limits or AI fingerprint.
  const expired=!!schwab.view?.snapshot && Date.now()-schwab.view.snapshot.at>720000;
  const broker = useMemo(()=>managed ? brokerPortfolio(model.state, schwab.view) : null,[managed,model.state,schwab.view,expired]);
  useEffect(()=>{if(managed && schwab.view)model.observeAccount(schwab.view);},[managed,schwab.view,model.observeAccount]);
  const scope=broker?.account?.id??(managed?'connecting':'local');
  const memory=useMemo(()=>new Map<string,unknown>(),[scope]);
  const setPage=(next:Page,restore=false)=>{
    memory.set('scroll.'+page,window.scrollY);
    changePage(next);
    if(restore){
      const position=next===page?0:Number(memory.get('scroll.'+next)??0);
      requestAnimationFrame(()=>window.scrollTo({top:position,behavior:'instant'}));
    }
  };
  const displayed = broker?.state ?? model.state;
  const orderFeed=!broker?.reason?broker?.account?.orderFeed:undefined;
  const plan=broker?.account && summary?.latest?.accountRef===broker.account.id?summary.latest:undefined;
  const archive=useExecutions(model.user!.username,broker?.account,plan);
  const watch=displayed.preferences.watch?.items;
  const poll = useLivePrices(schwab.view?.status === 'connected', schwab.view?.snapshot?.at,watch?.map(i=>i.symbol).join(','),scope);
  const quotes=useMemo(()=>mergedPrices(poll.prices,schwab.stream.prices),[poll.prices,schwab.stream.prices]);
  const portfolioSymbols=useMemo(()=>currentSymbols(schwab.view?.snapshot?.accounts.flatMap(a=>a.positions.map(p=>p.symbol))??[]),[schwab.view]);
  // An unrelated watchlist tick must not advance the portfolio or change its valuation.
  const prices=useMemo(()=>Object.fromEntries(portfolioSymbols.flatMap(s=>quotes[s]?[[s,quotes[s]]]:[])),[quotes,portfolioSymbols]);
  const feed={prices:quotes,watch,expected:portfolioSymbols,failed:poll.failed && !Object.keys(quotes).length,streaming:schwab.stream.quotes};
  const auth=authorizationClock(schwab.view?.authorized);
  const market = useMemo(()=>managed ? (schwab.view?.status === 'connected' ? applyPrices(model.automaticMarket, prices, feed.failed) : null) : model.market,
    [managed,schwab.view?.status,model.automaticMarket,prices,feed.failed,model.market]);
  useEffect(() => {
    if (!requestedPage) return;
    if(requestedPage==='alerts'){
      selectSettings('alerts');setPage('settings');setRequestedPage(null);
      requestAnimationFrame(()=>{
        document.getElementById('alert-history')?.scrollIntoView({block:'start'});
        if(alertId.current)window.dispatchEvent(new CustomEvent('trader-alert',{detail:alertId.current}));
        alertId.current='';
      });
      return;
    }
    if(requestedPage==='settings')selectSettings('account');
    setPage(requestedPage);
    window.scrollTo({ top: 0 });
    if(requestedPage==='analysis') setJump({target:'plan'});
    if(requestedPage==='settings') requestAnimationFrame(()=>document.getElementById('broker-account')?.scrollIntoView({block:'start'}));
    setRequestedPage(null);
  }, [requestedPage, setRequestedPage]);
  const [toast, setToast] = useState(''); const timer = useRef<ReturnType<typeof setTimeout> | null>(null); const fileInput = useRef<HTMLInputElement>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const notify = (text: string) => { if (timer.current) clearTimeout(timer.current); setToast(text); timer.current = setTimeout(() => setToast(''), 4500); };
  const run = (task: () => Promise<unknown>) => { void task().catch(error => notify(errorMessage(error))); };
  const close = () => { if (!model.saving) setDialog(null); };
  const done = (message = '已保存。') => { setDialog(null); notify(message); };
  const refreshAll=async()=>{
    if(managed) await schwab.sync('refresh');
    await model.refreshMarket();
  };
  const showLedger=(symbol='')=>{
    memory.set('transactions.inspect',symbol);
    memory.set('transactions.section','ledger');
    if(page==='holdings')resetLedger(n=>n+1);
    setPage('holdings');
    window.scrollTo({top:0});
  };
  const exportBackup = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(model.state, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a'); a.href = url; a.download = `ETHAN_TRADER_${new Date().toISOString().slice(0, 10)}.backup.json`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 3000); notify('备份已导出。');
  };
  const onAction = (action: string) => {
    if (model.saving) { notify('正在保存，请稍候。'); return; }
    if(action==='manage-watch'||action==='alert-history'){
      selectSettings('alerts');setPage('settings');
      requestAnimationFrame(()=>document.getElementById(action==='manage-watch'?'watch-alerts':'alert-history')?.scrollIntoView({block:'start'}));
      return;
    }
    if(action.startsWith('security:')){showLedger(action.slice(9));return;}
    if(action.startsWith('flow:')){
      const [from,to]=action.slice(5).split(',');
      memory.set('transactions.criteria',{...defaultFilters,from,to});
      memory.set('transactions.query','');memory.set('transactions.filter','all');
      showLedger();return;
    }
    if(action==='review'||action.startsWith('calendar:')){
      const day=action.slice(9);
      if(day){
        memory.set('profit-calendar.period','day');
        memory.set('profit-calendar.month',day.slice(0,7));
        memory.set('profit-calendar.day',day);
      }
      memory.set('performance.section','calendar');
      setPage('review');
      window.scrollTo({top:0});
      return;
    }
    if (managed && (action.startsWith('ledger-') || ['manual-price','record-trade','import','import-legacy','export','reset'].includes(action))) return;
    if (action.startsWith('ledger-edit:')) { setDialog({ kind: 'trade', id: action.slice(12) }); return; }
    if (action.startsWith('ledger-delete:')) { setDialog({ kind: 'delete', id: action.slice(14) }); return; }
    switch (action) {
      case 'record-trade': setDialog({ kind: 'trade' }); break;
      case 'manual-price': setDialog({ kind: 'mark' }); break;
      case 'market-refresh': run(refreshAll); break;
      case 'mask': run(() => model.save(draft => { draft.preferences.mask = !draft.preferences.mask; })); break;
      case 'logout': run(model.logout); break;
      case 'reload-cloud': run(async () => { await model.load(); notify('已重新载入。'); }); break;
      case 'export': exportBackup(); break;
      case 'import': fileInput.current?.click(); break;
      case 'import-legacy': try { const raw = localStorage.getItem(LEGACY_KEY); if (!raw) throw new Error('未找到旧版记录。'); setDialog({ kind: 'restore', state: decodeState(raw), legacy: true }); } catch (error) { notify(errorMessage(error)); } break;
      case 'install': run(async () => { if (!await pwa.install()) setDialog({ kind: 'install' }); }); break;
      case 'holdings': showLedger();break;
      case 'analysis': setPage('analysis'); window.scrollTo({ top: 0 }); break;
      case 'plan': case 'strategies': setPage('analysis');setJump({target:action});window.scrollTo({top:0});break;
      case 'privacy': case 'strategy': case 'reset': setDialog({ kind: action }); break;
    }
  };
  const openSettings=(anchor:string)=>{
    selectSettings(anchor==='risk-center'?'risk':'account');
    setPage('settings');
    requestAnimationFrame(()=>{
      const target=document.getElementById(anchor);
      if(target)target.scrollIntoView({block:'start'});
      else window.scrollTo({top:0});
    });
  };
  const quote = <Quote managed={managed} market={market} masked={model.state.preferences.mask} error={model.marketError} refreshing={model.refreshing} onAction={onAction}/>;
  const props = { state: displayed, market, onAction, managed };
  let modal: React.ReactNode = null;
  if (dialog) {
    const wrap = (title: string, subtitle: string, content: React.ReactNode) => <Modal key={dialog.kind + ('id' in dialog ? dialog.id ?? '' : '')} title={title} subtitle={subtitle} onClose={close} busy={model.saving}>{content}</Modal>;
    const formProps = { model, onCancel: close, onDone: () => done() };
    switch (dialog.kind) {
      case 'trade': modal = wrap(dialog.id ? '编辑记录' : '记一笔', '', <TradeForm {...formProps} id={dialog.id} onDone={() => { done('记录已保存。'); if (!dialog.id) showLedger(); }}/>); break;
      case 'mark': modal = wrap('更新估值', '', <MarkForm {...formProps}/>); break;
      case 'strategy': modal = wrap('策略参数', '', <StrategyForm {...formProps}/>); break;
      case 'delete': modal = wrap('删除这条记录？', '', <SaveForm id="delete-form" label="确认删除" onCancel={close} onSave={async () => { await model.save(draft => { draft.ledger = (draft.ledger ?? []).filter(t => t.id !== dialog.id); }); done('记录已删除。'); }}/>); break;
      case 'restore': modal = wrap(dialog.legacy ? '导入旧版记录？' : '恢复这份备份？', '将覆盖云端记录，请先导出备份。', <SaveForm id="restore-form" label={dialog.legacy ? '确认导入' : '确认恢复'} onCancel={close} onSave={async () => { await model.save(dialog.state); done('备份已恢复。'); setPage('holdings'); }}><p>{dialog.state.ledger?.length ?? dialog.state.trades.length} 条成交记录</p></SaveForm>); break;
      case 'reset': modal = wrap('清空云端记录？', '不可撤销，请先导出备份。', <><Button kind="secondary full" onClick={exportBackup}>先导出备份</Button><SaveForm id="reset-form" label="确认清空" onCancel={close} onSave={async () => { await model.save(freshState()); done('云端记录已清空。'); setPage('decision'); }}/></>); break;
      case 'privacy': modal = wrap('数据与隐私', '私人账户', <><div className="note-box"><h3>数据保存</h3><p>交易记录保存在云端。定时分析报告和嘉信快照在云端加密保存。</p><p>首页布局、手动报告、执行档案、决策复盘和独立模拟保存在本机。清除浏览器站点数据会移除这些记录。</p></div><div className="note-box"><h3>AI 分析</h3><p>分析使用持仓和可用现金摘要、未完成订单数量与行情。手动勾选后，才会附上相似决策的汇总统计。不会向模型发送账号或密钥，也不会自动下单。</p></div></>); break;
      case 'install': modal = wrap('添加到主屏幕', '在手机浏览器中打开。', <><div className="note-box"><h3>iPhone / iPad</h3><p>Safari → 分享 → 添加到主屏幕。</p></div><div className="note-box"><h3>Android</h3><p>Chrome → 菜单 → 安装应用。</p></div></>); break;
    }
  }
  return <div className="app-shell">
    <header className="app-header"><div className="header-inner">
      <div className="brand"><BrandMark/><strong>ETHAN<span>Trader</span></strong></div>
      <nav className="bottom-nav" aria-label="主导航" style={{
        '--nav-index': tabs.findIndex(([key]) => key === page),
        '--nav-count': tabs.length,
      } as React.CSSProperties}>
        {tabs.map(([key, icon, label]) => (
          <button key={key} className={`nav-item ${key === page ? 'active' : ''}`} data-action={`nav-${key}`}
            aria-current={key === page ? 'page' : undefined} disabled={model.saving}
            onClick={() => setPage(key,true)}>
            <span className="nav-icon"><Icon name={icon} size={21}/></span>
            <span>{label}</span>
          </button>
        ))}
      </nav>
      <div className="header-actions">
        <button className="icon-button" data-action="mask" aria-label={model.state.preferences.mask ? '显示金额' : '隐藏金额'} disabled={model.saving} onClick={() => onAction('mask')}><Icon name={model.state.preferences.mask ? 'eyeoff' : 'eye'}/></button>
        {managed ? <Button action="sync-broker" disabled={schwab.busy||model.refreshing} onClick={()=>run(refreshAll)}><Icon name="refresh" size={16}/>{schwab.busy||model.refreshing?'同步中':'同步嘉信'}</Button> : <Button action="record-trade" disabled={model.saving} onClick={()=>onAction('record-trade')}><Icon name="plus" size={17}/>记一笔</Button>}
      </div>
    </div></header>
    <main id="main" className={`page page-${page}`}><div id="network-status" className={`offline-bar ${pwa.online ? 'hidden' : ''}`}>当前离线 · 恢复网络后才能保存</div>
      {broker && page!=='settings' && (page==='decision'||broker.block) && <div className={'broker-status'+(broker.reason?' warning':'')}>
        <div className="broker-health">
          <span className="health-label">{broker.reason || '嘉信已对账'}{schwab.view?.snapshot && ' · '+new Date(schwab.view.snapshot.at).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})}</span>
          <button className="text-button" onClick={()=>openSettings(broker.mismatch||schwab.view?.status==='setup'?'broker-account':'risk-center')}>{broker.mismatch?'查看对账详情':broker.block && page!=='decision'?'计划暂停 · 查看原因':'风控中心'} <Icon name="chevron" size={14}/></button>
        </div>
        {page==='decision' && <button className="broker-orders" onClick={()=>openSettings('broker-account')}>
          <span>{schwab.stream.orders?'订单推送已连接':'订单定时同步'}{schwab.stream.activity && ' · '+schwab.stream.activity.label+' '+new Date(schwab.stream.activity.at).toLocaleTimeString('zh-CN',{hour12:false,timeZone:'Asia/Shanghai'})}</span>
          <span>{broker.account?'未完成 '+broker.account.orders.length+' 笔':'查看连接'} ›</span>
        </button>}
      </div>}
      {page!=='settings' && auth?.stage && <p className="notice">嘉信授权{auth.hours<=0?'已到预计续期时间':'预计还剩 '+auth.hours+' 小时'}，请在电脑上重新授权。</p>}
      <div hidden={page !== 'analysis'}><AiAnalysis market={market} executions={archive.stats} orderFeed={orderFeed} accountRef={broker?.account?.id} brokerOnly={model.brokerOnly}
        jump={jump} onSummary={setSummary} state={displayed} owner={model.user!.username} active={page === 'analysis'}/></div>
      <PageMemory.Provider key={scope} value={memory}>
      {page === 'decision' && <Overview {...props} layout={home.layout} quote={managed && (Object.keys(quotes).length>0 || watch?.length)?null:quote}
        intraday={broker?.account && !broker.mismatch?<IntradayCurve account={broker.account.id} stamp={schwab.view?.snapshot?.at}/>:undefined}
        snapshotAt={schwab.view?.snapshot?.at} available={broker?.available} historyWarning={managed?<MarketRecovery model={model}/>:null}
        pending={broker?.mismatch} account={broker?.account} live={managed?<LiveQuotes {...feed} onAction={onAction} masked={displayed.preferences.mask}/>:undefined}
        brief={managed && <DailyBrief summary={summary} block={broker?.block} masked={displayed.preferences.mask}
          live={prices.TQQQ} rules={displayed.preferences.alerts} onAction={onAction}/>}/>}
      {page === 'holdings' && (broker?.mismatch ? <p>待嘉信流水对账完成后显示交易记录。</p> : <Transactions key={ledgerVersion} {...props}/>)}
      {page === 'review' && (broker?.mismatch ? <p>待嘉信流水对账完成后显示收益。</p> :
        <Performance {...props} journal={journal} plan={plan} orderFeed={orderFeed} quote={quote} saving={model.saving}
          execution={<ExecutionArchive {...archive} entries={displayed.ledger??[]} market={market}/>}
          onSaveNote={note => run(async () => { await model.save(draft => { draft.reviewNote = note; }); notify('笔记已保存。'); })}/>)}
      </PageMemory.Provider>
      {page === 'settings' && <Settings section={settingsSection} select={selectSettings} homeEditor={home.editor} managed={managed} model={model} onAction={onAction} schwab={schwab}/>}
    </main>
    {modal}<div id="toast" className={`toast ${toast ? 'visible' : ''}`} role="status" aria-live="polite">{toast}</div>
    {!managed && <input type="file" id="backup-input" ref={fileInput} accept="application/json,.json" hidden onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (!file || model.saving) return; run(async () => { if (file.size > 4_000_000) throw new Error('备份超过 4 MB。'); setDialog({ kind: 'restore', state: decodeState(await file.text()) }); }); }}/>}
  </div>;
}
