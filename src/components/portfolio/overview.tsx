import { usePageState } from '../../hooks/use-page-state';
import { useMemo } from 'react';
import { marketFor } from '../../portfolio';
import { portfolioStats } from '../../lib/portfolio-stats';
import { formatters, localBeijing } from '../../lib/format';
import { Icon } from '../ui';
import { LegacyNotice, Positions, signed, tone, type PortfolioProps } from './shared';
import type { BrokerAccount } from '../../lib/broker-portfolio';
import { ProfitChart } from './profit-chart';

import { capitalReturn, currentReturn, rateNames, rateNotes, type RateBasis } from '../../lib/portfolio-returns';
import { newYorkDay } from '../../ai/market-clock.mjs';
import css from './analysis.module.css';
import home from './overview.module.css';
import styles from './asset-changes.module.css';
import {AssetChanges} from './asset-changes';
import {briefStatus,DailyBrief,type BriefProps} from './daily-brief';
import {windowReturn} from '../../lib/overview-returns';

const windows = [[1,'1日'],[7,'1周'],[30,'1月'],[90,'3月'],[365,'1年'],[0,'全部']] as const;
const stamp=(local:string)=>local.slice(5,16).replace('-','/').replace('T',' ');
type Result = { amount:number|null; rate:number|null };

function SourceTimes({snapshotAt,oldest,count}:{snapshotAt?:number;oldest:number;count:number}) {
  if(!snapshotAt&&!count)return null;
  const snapshot=snapshotAt?localBeijing(new Date(snapshotAt)):'';
  const estimate=count&&Number.isFinite(oldest)?localBeijing(new Date(oldest)):'';
  const sameDay=snapshot.slice(0,10)===estimate.slice(0,10);
  return <small className={'source-stamp '+home.times}>
    {snapshot && <span>快照 {stamp(snapshot)}</span>}
    {count>0 && <span>{estimate?(count>1?'持仓最早报价 ':'估算报价 ')+(sameDay?estimate.slice(11,16):stamp(estimate)):
      <strong>持仓报价不全</strong>}</span>}
    {(snapshot||estimate) && <span>北京</span>}
  </small>;
}

function ReturnRow({name,result,masked}:{name:string; result:Result; masked:boolean}) {
  return <tr><th scope="row">{name}</th>
    <td className={tone(result.amount,masked)}>{signed(result.amount,masked)}</td>
    <td className={tone(result.rate,masked)}>{signed(result.rate,masked,true)}</td>
  </tr>;
}

export function Overview({ state, market, onAction, quote, account, live, pending, snapshotAt, available, brief, historyWarning, intraday, layout }: PortfolioProps & {
  intraday?:React.ReactNode;layout?:{order:Record<string,number>;hidden:string[]};
  pending?:string|null;account?:BrokerAccount;live?:React.ReactNode;quote:React.ReactNode;
  brief?:BriefProps;snapshotAt?:number;available?:number|null;historyWarning?:React.ReactNode;
}) {
  const masked=state.preferences.mask;
  const {usd,pct}=formatters(masked);
  const [range,setRange]=usePageState('overview.range',0);
  const [basis,setBasis]=usePageState<RateBasis>('overview.basis','nav');
  const [showBasis,setShowBasis]=usePageState('overview.showBasis',false);
  const [showFormula,setShowFormula]=usePageState('overview.showFormula',false);
  const stats=useMemo(()=>portfolioStats(state.ledger??[],market,state.ledgerSplits),
    [state.ledger,state.ledgerSplits,market]);
  const {b,closeDay,peaks,curve,daily,points}=stats;
  const today=newYorkDay(Date.now());
  const interval=useMemo(()=>windowReturn(points,state.ledger??[],range,basis),[basis,state.ledger,points,range]);
  const rate=useMemo(()=>interval?interval.rate:currentReturn(basis,state.ledger??[],points,b,today),[interval,basis,state.ledger,points,b,today]);
  const amount=interval?interval.amount:b.total;
  const title=interval?(range===1?'当日收益':'近 '+range+' 天收益'):'累计收益';
  const dailyRate=daily&&points.length?capitalReturn(points.at(-2),points.at(-1)!):null;
  const showIntraday=range===1&&!!intraday;
  const held=b.positions.filter(p=>p.shares>0);
  const visibleOrders=layout?Object.entries(layout.order).filter(([name])=>
    !layout.hidden.includes(name)&&(name!=='holdings'||held.length>0)&&(name!=='returns'||!pending)
  ).map(([,order])=>order):[];
  const fullWidth=visibleOrders.length%2?Math.max(...visibleOrders):-1;
  function cardStyle(name:string){
    if(!layout)return;
    const order=layout.order[name];
    return {order,gridColumn:order===fullWidth?'1/-1':undefined};
  }
  const closedCost=b.bought-b.cost;
  const visible=interval?.curve??curve;
  const total=account ? account.liquidation : pending ? null : b.totalAssets;
  const stock=account ? account.positions.every(p=>p.value!==null) ? account.positions.reduce((n,p)=>n+p.value!,0) : null : pending ? null : b.marketValue;
  const allocation=total && total>0 && stock!==null?stock/total*100:null;
  const oldest=held.length?Math.min(...held.map(p=>Date.parse(marketFor(market,p.symbol)?.at??''))):NaN;
  const info=brief && briefStatus(brief);
  const plan=brief && info && <DailyBrief info={info} onAction={brief.onAction}/>;
  return <>
    <h1 className="visually-hidden">投资总览</h1>
    <LegacyNotice state={state}/>
    <div className={layout?'overview custom-home':'overview'}>
      <section style={cardStyle('summary')} className="card account-summary" aria-label="账户概况">
        <div className="balance-line">
          <div><div className="account-label">{account?'账户净值':'总资产'} <span>USD</span></div>
            <div className="value-big num">{usd(total)}</div>
          </div>
          {daily && <div className="daily-change">
            <div className="account-label">美东 {daily.key.slice(5).replace('-','/')} 收益</div>
            <div className={`num ${tone(daily.pnl,masked)}`}>{signed(daily.pnl,masked)} {dailyRate!==null && <span>{signed(dailyRate,masked,true)}</span>}</div>
          </div>}
          {!daily && !pending && b.bought>0 && <small>日收益待估值</small>}
        </div>
        <SourceTimes snapshotAt={snapshotAt} oldest={oldest} count={account&&!pending&&!masked&&!closeDay?held.length:0}/>
        {closeDay&&!masked&&<small className="source-stamp">持仓盈亏按美东 {closeDay} 收盘价估算</small>}
        {info?.priority && plan}
        {historyWarning}
        {pending ? <p className="small">对账完成后显示收益和持仓成本。</p> : <>
        {b.cash===null && <p className="small">等待账户资金信息</p>}
        {!masked && b.cash!==null && b.cash<0 && <p className="small negative">现金余额为负，请核对入金记录</p>}
        <div className="curve-top">
          <div>
            <div className={css.heading}>
              <h2>{title}</h2>
              {!masked && <select aria-label="累计收益率口径" value={basis} onChange={e=>setBasis(e.target.value as RateBasis)}>
                {Object.entries(rateNames).map(([key,label])=><option key={key} value={key}>{label}</option>)}
              </select>}
            </div>
            <div className={`total-gain num ${tone(amount,masked)}`}>{signed(amount,masked)} <span className={tone(rate,masked)}>{signed(rate,masked,true)}{basis==='xirr' && !masked?' 年化':''}</span></div>
          </div>
          {!masked && (curve.length>1||!!intraday) && <div className="range-picker" role="group" aria-label="收益曲线时间">
            {windows.map(([days,title])=><button key={days} onClick={()=>setRange(days)} aria-pressed={days===range}>{title}</button>)}
          </div>}
        </div>
        {!masked && interval && <div className={styles.range}>
          <span>{interval.start===interval.end?interval.end:interval.start+' 至 '+interval.end} · 美东</span>
          <span>净入金 {signed(interval.net,false)}</span>
          <button type="button" className="text-button" onClick={()=>onAction('flow:'+interval.start+','+interval.end)}>区间流水 <Icon name="chevron" size={12}/></button>
        </div>}
        {!masked && !showIntraday && curve.length>1 && <p className="section-note">{interval?'按区间起点前的估值计算':'美东交易日'} · 盘中按最新报价估算</p>}
        {!masked && (showIntraday ? intraday : visible.length>1 || visible[0]?.gapReason ? <ProfitChart curve={visible} metric="amount" year="" label={title+'走势'} compact onReview={day=>onAction('calendar:'+day)}/> :
          visible.length===1?<p className="section-note">当前区间只有一天数据，累计两天后显示收益曲线。</p>:
          <div className="empty chart-empty"><Icon name="chart" size={32}/><p>{b.bought ? '等待持仓估值' : '还没有收益记录'}</p></div>)}
        {!masked && (b.bought>0 || b.deposits>0) && <details className={css.formula} open={showFormula} onToggle={e=>setShowFormula(e.currentTarget.open)}>
          <summary>{rate===null?'收益率待估值 · ':''}{rateNames[basis]}如何计算</summary>
          <p>{interval&&basis==='cost'?'区间收益除以期初持仓市值与期间买入支出之和。':rateNotes[basis]}{rate===null&&basis!=='cost'?' 请核对资金流水、持仓报价及有效天数。':''}</p>
        </details>}
        </>}
        <div className="balance-detail">
          <div><small>持仓市值</small><strong className="num">{usd(stock)}</strong></div>
          <div><small>现金余额</small><strong className="num">{usd(account ? account.cash : pending ? null : b.cash)}</strong></div>
          {account && <><div><small>可用现金</small><strong className="num">{usd(available)}</strong></div>
          <div><small>持仓占比</small><strong className="num">{pct(allocation)}</strong></div></>}
        </div>
        {account && !masked && allocation!==null && allocation>=0 && allocation<=100 &&
          <div className="allocation-bar" aria-hidden="true"><span style={{width:allocation+'%'}}/></div>}
        {!masked && !pending && daily && <AssetChanges entries={state.ledger??[]} points={points} onAction={onAction}/>}
        {!info?.priority && plan}
      </section>
      {!layout?.hidden.includes('market') && <div data-home="market" style={cardStyle('market')} className={'card market-card'+(!quote?' watchlist':'')}>
        {quote}
        {live}
        <button type="button" className="analysis-link" data-action="analysis" onClick={()=>onAction('analysis')}><Icon name="spark" size={17}/>查看 AI 分析<Icon name="chevron" size={16}/></button>
        {!quote && <button type="button" className="analysis-link" data-action="strategies" onClick={()=>onAction('strategies')}><Icon name="chart" size={17}/>模拟策略表现<Icon name="chevron" size={16}/></button>}
      </div>}
      {!pending && !layout?.hidden.includes('returns') && <section data-home="returns" style={cardStyle('returns')} className="card return-card">
        <div className="between">
          <h2>收益表现</h2>
          <button type="button" aria-label="收益计算方式" aria-expanded={showBasis} aria-controls="return-basis" className="icon-button quiet" onClick={()=>setShowBasis(!showBasis)}><Icon name="info" size={18}/></button>
        </div>
        <div className="basis" id="return-basis" hidden={!showBasis}>
          <p>浮盈率按持仓成本计算，成交收益率按已卖出部分的成本计算，均计入手续费。</p>
          <p>浮盈高点取自每日估值，成交高点按每笔卖出更新。金额和比率分别取最高值。</p>
          <p>累计收益含净分红和现金调账。默认净值回报和日收益率均以期初净值加期间入金作为分母。</p>
          <p>收益曲线和日历按美东交易日分组，收盘后使用当日收盘价。实时报价和成交时间按北京时间显示。</p>
          {account && <p>净值和持仓占比按嘉信快照，持仓占比为持仓净市值除以账户净值。可用现金已扣风控额外预留。{closeDay?'盘后报价不全，累计收益统一按当日收盘价估算。':'累计收益金额按最新持仓报价估算，盘后可能与曲线末值不同。'}</p>}
        </div>
        <table className="returns-table num">
          <thead><tr><th scope="col">项目</th><th scope="col">金额</th><th scope="col">收益率</th></tr></thead>
          <tbody>
            <ReturnRow name="浮动盈亏" result={{amount:b.unrealized,rate:b.unrealized!==null && b.cost>0 ? b.unrealized/b.cost*100:null}} masked={masked}/>
            <ReturnRow name="已实现收益" result={{amount:b.realized,rate:closedCost>1e-7?b.realized/closedCost*100:null}} masked={masked}/>
            <ReturnRow name="累计最高浮盈" result={peaks.floating} masked={masked}/>
            <ReturnRow name="累计最高成交收益" result={peaks.realized} masked={masked}/>
          </tbody>
        </table>
        <button type="button" className="text-button review-shortcut" onClick={()=>onAction('review')}>查看收益日历与复盘<Icon name="chevron" size={14}/></button>
      </section>}
    {held.length>0 && !layout?.hidden.includes('holdings') && <section data-home="holdings" style={cardStyle('holdings')} className="card overview-holdings">
      <div className="between"><h2>当前持仓</h2>
        <button className="text-button" onClick={()=>onAction('holdings')}>成交记录<Icon name="chevron" size={15}/></button>
      </div>
      {closeDay&&!masked&&<small>按美东 {closeDay} 收盘价估算</small>}
      <Positions positions={held} masked={masked} onInspect={symbol=>onAction('security:'+symbol)}/>
    </section>}
    </div>
  </>;
}
