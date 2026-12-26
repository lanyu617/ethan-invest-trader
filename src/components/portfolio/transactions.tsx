import { usePageState } from '../../hooks/use-page-state';
import { useMemo } from 'react';
import { value, isCash, saleResults, symbolOf } from '../../portfolio';
import { beijingTime, formatters } from '../../lib/format';
import { Icon, Intro, Metric } from '../ui';
import { LegacyNotice, signed, tone, type PortfolioProps } from './shared';
import { SectionNav } from '../section-nav';
import { defaultFilters,filterTransactions } from '../../lib/portfolio-report';
import { ledgerPositions } from '../../lib/ledger-positions';
import css from './analysis.module.css';
import style from './transactions.module.css';

const labels={buy:'买入',sell:'卖出',dividend:'分红',income:'分红或调整',split:'拆股',cash:'入金','cash-out':'出金'};
const sections=[['ledger','交易流水'],['held','当前持仓'],['closed','历史清仓']] as const;

function PositionList({balance,positions,closed,masked,onInspect}:{
  balance:ReturnType<typeof value>;positions:ReturnType<typeof ledgerPositions>;
  closed:boolean;masked:boolean;onInspect:(symbol:string)=>void;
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
      <p className={style.note}>{closed?'按最近卖出日排序，汇总每只证券历次交易和净分红，已计费用。':
        '点选证券查看相关流水。缺少有效报价时，对应市值和浮动盈亏留空。'}</p>
      <div>{rows.map(p=>{
        const exited='lastSold' in p;
        const amount=exited?p.total:p.unrealized;
        const rate=p.unrealized!==null&&p.cost>0?p.unrealized/p.cost*100:null;
        return <button type="button" className={style.security} key={p.symbol} onClick={()=>onInspect(p.symbol)}
          aria-label={'查看 '+p.symbol+' 交易流水'}>
          <span className={style.symbol}><b>{p.symbol}</b>
            <small>{exited?'最近卖出 '+p.lastSold+' 美东':qty(p.shares)+' 股'}</small></span>
          <span><small>{exited?'卖出已实现':'持仓均价'}</small>
            <b>{exited?signed(p.realized,masked):usd(p.average)}</b></span>
          <span><small>{exited?'净分红':'市值'}</small><b>{usd(exited?p.dividends:p.marketValue)}</b></span>
          <span className={style.gain}><small>{exited?'累计收益':'浮动盈亏'}</small>
            <b className={tone(amount,masked)}>{signed(amount,masked)}</b>
            {!exited&&<span className={tone(rate,masked)}>{signed(rate,masked,true)}</span>}</span>
          <Icon name="chevron" size={16}/>
        </button>;
      })}</div>
    </>}
  </section>;
}

export function Transactions({ state, market, onAction, managed }: PortfolioProps) {
  const entries = state.ledger ?? [];
  const {usd,qty}=formatters(state.preferences.mask);
  const [section,setSection]=usePageState('transactions.section','ledger');
  const [query,search]=usePageState('transactions.query','');
  const [filter,setFilter]=usePageState('transactions.filter','all');
  const [criteria,change]=usePageState('transactions.criteria',defaultFilters);
  const symbols=useMemo(()=>[...new Set(entries.filter(e=>!isCash(e.kind)&&e.kind!=='income').map(symbolOf))].sort(),[entries]);
  const effective=state.preferences.mask?{...criteria,outcome:''}:criteria;
  const {from,to,symbol,direction,outcome}=effective;
  const active=Object.values(effective).filter(Boolean).length;
  const {b,sales}=useMemo(()=>{
    const valuation=market??{price:0,at:'',source:'',marks:[],splits:state.ledgerSplits??[]};
    return {b:value(entries,valuation,null),sales:new Map(saleResults(entries,valuation).map(s=>[s.entry.id,s]))};
  },[entries,state.ledgerSplits,market]);
  const heading=<><Intro>成交与资金</Intro>
    <SectionNav label="成交分区" items={sections} value={section} onChange={setSection}/>
    <LegacyNotice state={state}/></>;
  if(section!=='ledger')return <>{heading}
    <PositionList balance={b} positions={ledgerPositions(b.positions,sales.values())}
      closed={section==='closed'} masked={state.preferences.mask} onInspect={code=>{
        search('');setFilter('trades');change({...defaultFilters,symbol:code});setSection('ledger');
        window.scrollTo({top:0});
      }}/>
  </>;
  const rows=filterTransactions(entries,sales,filter,query,effective);
  return <>{heading}
    <div className={'ledger-grid '+style.ledger}>
      <section className={'card activity '+style.filters} aria-label="资金与交易筛选">
          <div className="review-metrics"><Metric label="现金余额" value={usd(b.cash)} note={state.preferences.mask?undefined:b.cash===null?'未找到入金记录':b.cash<0?'余额为负，请核对入金':undefined}/><Metric label="累计净入金" value={usd(b.deposits-b.withdrawals)}/></div>
          <details className="account-details"><summary>资金明细</summary><div className="review-metrics">
            <Metric label="持仓成本" value={usd(b.cost)}/><Metric label="累计买入" value={usd(b.bought)}/>
            <Metric label="分红与调整" value={usd(b.dividends)}/><Metric label="总费用" value={usd(b.fees)}/>
          </div></details>
        {entries.length>0 && <div className="ledger-search">
          <input type="search" aria-label="搜索交易记录" placeholder="搜索代码、交易类型或日期" value={query} onChange={e=>search(e.target.value)}/>
          {query && <button className="icon-button" aria-label="清空搜索" onClick={()=>search('')}><Icon name="close" size={16}/></button>}
        </div>}
        {entries.length>0 && <div className="range-picker" role="group" aria-label="筛选记录">
          {[['all','全部'],['trades','证券'],['cash',managed?'资金':'出入金']].map(([key,title])=><button key={key} aria-pressed={filter===key} onClick={()=>{
            setFilter(key);
            if(key==='cash')change({...criteria,direction:'',outcome:'',symbol:''});
          }}>{title}</button>)}
        </div>}
        {symbol&&<button type="button" className={style.symbolFilter} aria-label={'清除证券筛选 '+symbol}
          onClick={()=>change({...criteria,symbol:''})}>{symbol}<Icon name="close" size={14}/></button>}
        {entries.length>0 && <details className={css.filters}>
          <summary>组合筛选{active>0?' · '+active+' 项':''}</summary>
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
              {!state.preferences.mask && <label>已实现盈亏<select value={outcome} onChange={e=>change({...criteria,outcome:e.target.value,direction:e.target.value?'sell':direction})}>
                <option value="">不限</option><option value="profit">盈利</option><option value="loss">亏损</option><option value="flat">持平</option>
              </select></label>}
            </>}
            <button type="button" className="text-button" onClick={()=>{change(defaultFilters);search('');setFilter('all');}}>清除筛选</button>
          </div>
          {from&&to&&from>to&&<p role="alert">起始日期应早于或等于结束日期。</p>}
        </details>}
      </section>
      <section className="card activity">
        <div className="between"><h2>交易记录 <small className="result-count">{rows.length} 笔</small></h2>{!managed && <button className="icon-button quiet" title="导出备份" aria-label="导出备份" data-action="export" onClick={()=>onAction('export')}><Icon name="download" size={18}/></button>}</div>
        {rows.length ? rows.map(t=>{
          const sale=sales.get(t.id);
          return <article className="trade-row" key={t.id}>
          <div className="trade-summary">
            <div><strong>{t.kind==='income'?'USD':isCash(t.kind)?labels[t.kind]:symbolOf(t)}</strong>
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
        </article>;}) : <div className="empty"><p>{query.trim()||active?'没有匹配的记录，试试其他关键词或分类。':entries.length?'暂无此类记录':'还没有交易记录'}</p></div>}
      </section>
    </div>
  </>;
}
