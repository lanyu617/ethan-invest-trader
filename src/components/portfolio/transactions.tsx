import { usePageState } from '../../hooks/use-page-state';
import { useMemo } from 'react';
import { type value, isCash, saleResults, symbolOf } from '../../portfolio';
import { displayBalance } from '../../lib/portfolio-stats';
import { beijingTime, formatters } from '../../lib/format';
import { Icon, Intro, Metric } from '../ui';
import { LegacyNotice, signed, tone, type PortfolioProps } from './shared';
import { SectionNav } from '../section-nav';
import { defaultFilters,filterTransactions,type TradeFilters } from '../../lib/portfolio-report';
import { ledgerPositions } from '../../lib/ledger-positions';
import { tradeRounds,transactionTotals } from '../../lib/transaction-insights';
import { RoundReview,SecurityDetail } from './security-detail';
import css from './analysis.module.css';
import style from './transactions.module.css';

const labels={buy:'买入',sell:'卖出',dividend:'分红',income:'分红或调整',split:'拆股',cash:'入金','cash-out':'出金'};
const sections=[['ledger','交易流水'],['held','当前持仓'],['closed','历史清仓']] as const;

function activeFilters({from,to,symbol,direction,outcome}:TradeFilters){
  const chips:{name:string;label:string;clear:Partial<TradeFilters>}[]=[];
  if(from||to){
    const range=from===to?from:from&&to?from+' 至 '+to:from?from+' 起':'截至 '+to;
    chips.push({name:'日期',label:'美东 '+range,clear:{from:'',to:''}});
  }
  if(symbol)chips.push({name:'证券',label:symbol,clear:{symbol:''}});
  if(direction)chips.push({name:'方向',label:direction==='buy'?'买入':'卖出',clear:{direction:''}});
  if(outcome){
    const result=outcome==='profit'?'盈利':outcome==='loss'?'亏损':'持平';
    chips.push({name:'盈亏',label:direction?result:'卖出'+result,clear:{outcome:''}});
  }
  return chips;
}

function PositionList({balance,positions,closed,masked,onInspect,onLedger}:{
  balance:ReturnType<typeof value>;positions:ReturnType<typeof ledgerPositions>;
  closed:boolean;masked:boolean;onInspect:(symbol:string)=>void;onLedger:(symbol:string)=>void;
}){
  const {usd,qty}=formatters(masked);
  const rows=closed?positions.closed:positions.held;
  const title=closed?'历史清仓':'当前持仓';
  const realized=positions.closed.reduce((n,p)=>n+p.realized,0);
  const dividends=positions.closed.reduce((n,p)=>n+p.dividends,0);
  const gain=closed?realized+dividends:balance.unrealized;
  return <section className={'card '+style.positions} aria-label={title}>
    <div className="between"><h2>{title}</h2><small>{rows.length} 只证券</small></div>
    {rows.length===0?<div className="empty"><Icon name="wallet" size={28}/>
      <p>{closed?'暂无已清仓证券。全部卖出后可在这里回看收益。':'当前没有持仓。可在交易流水中查看历史记录。'}</p>
    </div>:<>
      <div className={style.totals}>
        <div><small>{closed?'累计收益':'浮动盈亏'}</small>
          <strong className={tone(gain,masked)}>{signed(gain,masked)}</strong></div>
        <div><small>{closed?'卖出已实现':'持仓市值'}</small>
          <strong>{closed?signed(realized,masked):usd(balance.marketValue)}</strong></div>
        <div><small>{closed?'净分红':'持仓成本'}</small>
          <strong>{usd(closed?dividends:balance.cost)}</strong></div>
      </div>
      <p className={style.note}>{closed?'仅显示目前无持仓的证券，汇总历次交易和净分红，已计费用。':
        '缺少有效报价时，对应市值和浮动盈亏留空。'}{!masked&&'点选证券查看个股详情。'}</p>
      <div>{rows.map(p=>{
        const exited='lastSold' in p;
        const amount=exited?p.total:p.unrealized;
        const rate=p.unrealized!==null&&p.cost>0?p.unrealized/p.cost*100:null;
        return <div className={style.securityRow} key={p.symbol}>
          <button type="button" className={style.security} data-inspect={'position-'+p.symbol} onClick={()=>masked?onLedger(p.symbol):onInspect(p.symbol)}
            aria-label={'查看 '+p.symbol+(masked?' 交易流水':' 个股详情')}>
          <span className={style.symbol}><b>{p.symbol}</b>
            <small>{exited?'最近卖出 '+p.lastSold+' 美东':qty(p.shares)+' 股'}</small></span>
          <span><small>{exited?'卖出已实现':'持仓均价'}</small>
            <b>{exited?signed(p.realized,masked):usd(p.average)}</b></span>
          <span><small>{exited?'净分红':'市值'}</small><b>{usd(exited?p.dividends:p.marketValue)}</b></span>
          <span className={style.gain}><small>{exited?'累计收益':'浮动盈亏'}</small>
            <b className={tone(amount,masked)}>{signed(amount,masked)}</b>
            {!exited&&<span className={tone(rate,masked)}>{signed(rate,masked,true)}</span>}</span>
          </button>
          {!masked&&<button type="button" className={'text-button '+style.link}
            aria-label={'查看 '+p.symbol+' 交易流水'} onClick={()=>onLedger(p.symbol)}>流水<Icon name="chevron" size={13}/></button>}
        </div>;
      })}</div>
    </>}
  </section>;
}

export function Transactions({ state, market, onAction, managed, inspected='', fromOverview, onBack, onLeave }: PortfolioProps & {
  inspected?:string; fromOverview:boolean; onBack:()=>void; onLeave:()=>void;
}) {
  const entries = state.ledger ?? [];
  const {usd,qty}=formatters(state.preferences.mask);
  const [section,setSection]=usePageState('transactions.section','ledger');
  const [byRound,chooseRounds]=usePageState('transactions.byRound',true);
  const [query,search]=usePageState('transactions.query','');
  const [filter,setFilter]=usePageState('transactions.filter','all');
  const [criteria,change]=usePageState('transactions.criteria',defaultFilters);
  const [filtersOpen,setFiltersOpen]=usePageState('transactions.filtersOpen',false);
  const [fundsOpen,setFundsOpen]=usePageState('transactions.fundsOpen',false);
  const symbols=useMemo(()=>[...new Set(entries.filter(e=>!isCash(e.kind)&&e.kind!=='income').map(symbolOf))].sort(),[entries]);
  const effective=state.preferences.mask?{...criteria,outcome:''}:criteria;
  const {from,to,symbol,direction,outcome}=effective;
  const masked=state.preferences.mask;
  const valuation=useMemo(()=>market??{price:0,at:'',source:'',marks:[],splits:state.ledgerSplits??[]},[state.ledgerSplits,market]);
  const {b,closeDay}=useMemo(()=>displayBalance(entries,valuation),[entries,valuation]);
  const sales=useMemo(()=>new Map(saleResults(entries,valuation).map(s=>[s.entry.id,s])),[entries,valuation]);
  const showRounds=!masked&&(!!inspected||section==='closed');
  const rounds=useMemo(()=>showRounds?tradeRounds(entries,valuation,b,sales):[],[showRounds,entries,valuation,b,sales]);
  const onDay=(day:string)=>onAction('calendar:'+day);
  const open=(code:string)=>onAction('security:'+code);
  const leaveDetail=()=>{
    onLeave();
    window.scrollTo({top:0,behavior:'instant'});
  };
  const onLedger=(code:string)=>{
    search('');setFilter('trades');change({...defaultFilters,symbol:code});setSection('ledger');
    leaveDetail();
  };
  const heading=<><Intro>成交与资金</Intro>
    <SectionNav label="成交分区" items={sections} value={inspected?'':section} onChange={next=>{leaveDetail();setSection(next);}}/>
    <LegacyNotice state={state}/>
    {closeDay&&!masked&&(inspected||section==='held')&&<p className="section-note">持仓市值和盈亏按美东 {closeDay} 收盘价估算。</p>}</>;
  if(inspected)return <>{heading}
    <div className={style.back}>
      <button type="button" id="security-back" className="text-button" onClick={onBack}>‹ 返回{fromOverview?'总览':sections.find(([key])=>key===section)?.[1]}</button>
      <button type="button" className="text-button" onClick={()=>onLedger(inspected)}>查看{inspected}流水 ›</button>
    </div>
    {masked?<p className="notice">个股详情已随金额隐藏。</p>:
      <SecurityDetail key={inspected} symbol={inspected} balance={b} entries={entries} market={valuation} rounds={rounds}
        reviewNote={state.reviewNote} onDay={onDay}/>}
  </>;
  if(section!=='ledger'){
    const closed=masked||section!=='closed'?[]:rounds.filter(r=>!!r.end);
    return <>{heading}
      {!!closed.length&&<div className={'range-picker '+style.mode} role="group" aria-label="清仓统计方式">
        <button type="button" aria-pressed={byRound} onClick={()=>chooseRounds(true)}>按轮次</button>
        <button type="button" aria-pressed={!byRound} onClick={()=>chooseRounds(false)}>按证券</button>
      </div>}
      {!masked&&closed.length>0&&byRound?<RoundReview rounds={closed} reviewNote={state.reviewNote} onDay={onDay} onInspect={open}/>:
        <PositionList balance={b} positions={ledgerPositions(b.positions,sales.values())}
          closed={section==='closed'} masked={masked} onInspect={open} onLedger={onLedger}/>}
    </>;
  }
  const rows=filterTransactions(entries,sales,filter,query,effective);
  const chips=activeFilters(effective);
  const filtered=chips.length>0||filter!=='all'||!!query.trim();
  const clearFilters=()=>{change(defaultFilters);search('');setFilter('all');};
  const totals=!masked&&rows.length&&filtered?transactionTotals(rows,sales):null;
  return <>{heading}
    <div className={'ledger-grid '+style.ledger}>
      <section className={'card activity '+style.filters} aria-label="资金与交易筛选">
          <div className="review-metrics"><Metric label="现金余额" value={usd(b.cash)} note={state.preferences.mask?undefined:b.cash===null?'未找到入金记录':b.cash<0?'余额为负，请核对入金':undefined}/><Metric label="累计净入金" value={usd(b.deposits-b.withdrawals)}/></div>
          <details className="account-details" open={fundsOpen} onToggle={e=>setFundsOpen(e.currentTarget.open)}><summary>资金明细</summary><div className="review-metrics">
            <Metric label="持仓成本" value={usd(b.cost)}/><Metric label="累计买入" value={usd(b.bought)}/>
            <Metric label="分红与调整" value={usd(b.dividends)}/><Metric label="总费用" value={usd(b.fees)}/>
          </div></details>
        {(entries.length>0||filtered) && <>
        <div className="ledger-search">
          <input type="search" aria-label="搜索交易记录" placeholder="搜索代码、交易类型或日期" value={query} onChange={e=>search(e.target.value)}/>
          {query && <button type="button" className="icon-button" aria-label="清空搜索" onClick={()=>search('')}><Icon name="close" size={16}/></button>}
        </div>
        <div className={style.filterBar}>
          <div className="range-picker" role="group" aria-label="筛选记录">
            {[['all','全部'],['trades','证券'],['cash',managed?'资金':'出入金']].map(([key,title])=><button type="button" key={key} aria-pressed={filter===key} onClick={()=>{
              setFilter(key);
              if(key==='cash')change({...criteria,direction:'',outcome:'',symbol:''});
            }}>{title}</button>)}
          </div>
          {filtered&&<button type="button" className="text-button" onClick={clearFilters}>清除筛选</button>}
        </div>
        {chips.length>0&&<div className={style.chips} role="group" aria-label="已选条件">
          {chips.map(chip=><button key={chip.name} type="button" className={style.chip}
            aria-label={'清除'+chip.name+'筛选 '+chip.label} onClick={()=>change({...criteria,...chip.clear})}>
            <span>{chip.label}</span><Icon name="close" size={14}/>
          </button>)}
          {symbol&&!masked&&<button type="button" className="text-button" data-inspect="filter" onClick={()=>open(symbol)}>个股详情 ›</button>}
        </div>}
        <details className={css.filters} open={filtersOpen} onToggle={e=>setFiltersOpen(e.currentTarget.open)}>
          <summary>组合筛选{chips.length>0?' · '+chips.length+' 项':''}</summary>
          <div className={css.fields}>
            <label>起始日期（美东）<input type="date" value={from} max={to||undefined} onChange={e=>change({...criteria,from:e.target.value})}/></label>
            <label>结束日期（美东）<input type="date" value={to} min={from||undefined} onChange={e=>change({...criteria,to:e.target.value})}/></label>
            {filter!=='cash' && <>
              <label>证券代码<select value={symbol} onChange={e=>change({...criteria,symbol:e.target.value})}>
                <option value="">不限</option>{symbols.map(s=><option key={s}>{s}</option>)}
              </select></label>
              <label>买卖方向<select value={direction} onChange={e=>change({...criteria,direction:e.target.value,outcome:e.target.value==='buy'?'':outcome})}>
                <option value="">不限</option><option value="buy">买入</option><option value="sell">卖出</option>
              </select></label>
              {!masked && <label>已实现盈亏<select value={outcome} onChange={e=>change({...criteria,outcome:e.target.value,direction:e.target.value&&direction==='buy'?'':direction})}>
                <option value="">不限</option><option value="profit">盈利</option><option value="loss">亏损</option><option value="flat">持平</option>
              </select></label>}
            </>}
          </div>
        </details>
        {from&&to&&from>to&&<p role="alert" className={style.invalid}>起始日期不能晚于结束日期。</p>}
        </>}
      </section>
      <section className="card activity">
        <h2>交易记录 <small className="result-count" role="status">{rows.length} 笔</small></h2>
        {totals&&<section className={style.subtotal} aria-label="筛选小计">
          <div className="between"><h3>筛选小计</h3><small>已计费用 {usd(totals.fees)}</small></div>
          <div>
            {filter!=='cash'&&<>
              <span>买入支出 <b>{usd(totals.bought)}</b></span>
              <span>卖出收入 <b>{usd(totals.sold)}</b></span>
              <span>卖出已实现 <b className={tone(totals.realized,false)}>{signed(totals.realized,false)}</b></span>
              <span>已实现含分红及调整 <b className={tone(totals.net,false)}>{signed(totals.net,false)}</b></span>
            </>}
            {filter!=='trades'&&<span>净入金 <b>{signed(totals.netFunding,false)}</b></span>}
            {filter==='cash'&&<span>分红与调整 <b>{signed(totals.income,false)}</b></span>}
            <span>现金净变动 <b>{signed(totals.cashChange,false)}</b></span>
          </div>
          {filter!=='cash'&&<p>卖出盈亏按完整流水的持仓成本计算，不含浮动盈亏。</p>}
        </section>}
        {rows.length ? rows.map(t=>{
          const sale=sales.get(t.id);
          return <article className="trade-row" key={t.id}>
          <div className="trade-summary">
            <div>{!masked&&!isCash(t.kind)&&t.kind!=='income'?<button type="button" className={style.code}
              data-inspect={'trade-'+t.id} aria-label={symbolOf(t)+' 个股详情'} onClick={()=>open(symbolOf(t))}>{symbolOf(t)}</button>:
              <strong>{t.kind==='income'?'USD':isCash(t.kind)?labels[t.kind]:symbolOf(t)}</strong>}
              {!isCash(t.kind) && <span className={`kind ${t.kind}`}>{labels[t.kind]}</span>}
            </div>
            <strong className="num">{isCash(t.kind)?`${state.preferences.mask?'':t.kind==='cash'?'+':'−'}${usd(t.price)}`:
              t.kind==='income'?usd(t.price):t.kind==='dividend'?usd(t.price-t.fee):t.kind==='split'?`${qty(t.shares)} → ${qty(t.price)}`:`${qty(t.shares)} 股 × ${usd(t.price)}`}</strong>
          </div>
          <div className="trade-meta"><time dateTime={t.tradeDate??t.at}>{t.tradeDate?`${t.tradeDate} 美东`:`${beijingTime(t.at)} 北京`}</time>
            {t.fee>0 && <span>费用 {usd(t.fee)}</span>}
            {!managed && <div className="trade-actions">
              <button className="icon-button" aria-label="编辑" data-action={`ledger-edit:${t.id}`} onClick={()=>onAction(`ledger-edit:${t.id}`)}><Icon name="edit" size={15}/></button>
              <button className="icon-button remove" aria-label="删除" data-action={`ledger-delete:${t.id}`} onClick={()=>onAction(`ledger-delete:${t.id}`)}><Icon name="trash" size={15}/></button>
            </div>}
          </div>
          {sale && !state.preferences.mask && <div className="trade-meta">
            <span className={tone(sale.profit,false)}>已实现 {signed(sale.profit,false)}</span>
            <span>加权持有 {sale.daysHeld.toFixed(1)} 天</span>
          </div>}
          {t.note && !state.preferences.mask && <p className="small">{t.note}</p>}
        </article>;}) : <div className="empty"><p>{!entries.length?'还没有交易记录':filtered?'没有匹配的记录，请调整或清除筛选条件。':'暂无此类记录'}</p></div>}
      </section>
    </div>
  </>;
}
