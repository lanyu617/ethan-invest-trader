import { usePageState } from '../../hooks/use-page-state';
import { useEffect, useMemo, useState } from 'react';
import { matchReceipt, type OrderFeed } from '../../ai/broker-orders';
import type { DayPlan } from '../../ai/day-plan';
import type { Performance as Paper } from '../../ai/performance-types';
import { api } from '../../lib/client-api';
import { formatters } from '../../lib/format';
import { afterDays, allocation, commonRisk, portfolioRisk, tradeStats, weeklyReport } from '../../lib/portfolio-review';
import type { portfolioStats } from '../../lib/portfolio-stats';
import { periodKey, tradeDay, type Entry } from '../../portfolio';
import { Icon } from '../ui';
import { ProfitChart } from './profit-chart';
import { signed, tone } from './shared';
import css from './review.module.css';

type Stats=ReturnType<typeof portfolioStats>;
const {usd,pct}=formatters(false);
const price=(n:number)=>'$'+n.toFixed(4).replace(/(\.\d{2})00$/,'$1');

export function Figure({label,children}:{label:string;children:React.ReactNode}) {
  return <div><small>{label}</small><strong className="num">{children}</strong></div>;
}

export function Gain({amount}:{amount:number|null}) {
  return <span className={tone(amount,false)}>{signed(amount,false)}</span>;
}

function ExecutionReview({plan,feed}:{plan:DayPlan;feed?:OrderFeed}){
  const orders=plan.orders.map(order=>({order,...matchReceipt(plan,order,feed)}));
  return <details className={css.fold}>
    <summary>计划价与实际成交价 · TQQQ</summary>
    <p>美东 {plan.day} · 仅对比唯一匹配、含成交明细的嘉信 Day 单。差额为成交均价减计划价，未扣费用。外部委托按条件推断匹配。</p>
    {orders.map(({order,text,execution})=><div key={order.id} className={css.row}>
      <div>{order.side==='buy'?'限价买入':'触发卖出'} <b>{usd(order.price)}</b><small>{order.shares} 股 · {text}</small></div>
      {execution?<div>均价 <b>{price(execution.price)}</b>
        <small>成交 {execution.shares} 股 · 每股差额 {execution.price>=order.price?'+':'−'}{price(Math.abs(execution.price-order.price))}</small>
      </div>:<small>成交价待核实</small>}
    </div>)}
  </details>;
}

export function ReviewPanel({entries,stats,today,plan,orderFeed}:{
  entries:Entry[];stats:Stats;today:string;plan?:DayPlan;orderFeed?:OrderFeed;
}){
  const [week,select]=usePageState('review-panels.week','');
  const monday=periodKey(today,'week').slice(0,10);
  const {points,sales}=stats;
  const report=weeklyReport(entries,sales,points,week||today);
  const performance=tradeStats(sales);
  const first=entries[0] && tradeDay(entries[0]);
  const through=points.findLast(p=>p.day>=report.start&&p.day<=report.end)?.day;
  return <section className="card" aria-label="交易复盘">
    <div className={css.head}>
      <h2>每周复盘</h2>
      <div className={css.pager}>
        <button type="button" aria-label="上一周" disabled={!first||report.start<=first}
          onClick={()=>select(afterDays(report.start,-7))}>‹</button>
        <button type="button" disabled={!week} onClick={()=>select('')}>本周</button>
        <button type="button" aria-label="下一周" disabled={report.start>=monday}
          onClick={()=>select(report.end>=afterDays(monday,-1)?'':afterDays(report.start,7))}>›</button>
      </div>
    </div>
    <p className={css.note}>{report.start} 至 {report.end} · 美东时间{through?' · 估值截至 '+through.slice(5):''}</p>
    <div className={css.grid}>
      <Figure label="周收益"><Gain amount={report.pnl}/></Figure>
      <Figure label="卖出已实现"><Gain amount={report.realized}/></Figure>
      <Figure label="浮盈亏变化"><Gain amount={report.change}/></Figure>
      <Figure label="分红与调整"><Gain amount={report.income}/></Figure>
    </div>
    <p className={css.note}>{report.buys} 笔买入，{report.sold.length} 笔卖出，{report.stats.wins} 笔盈利。费用 {usd(report.fees)} 已计入成本或净额。
      {report.pnl===null?'周初或最新估值不足，暂不计算周收益。':''}</p>
    <details className={css.fold}>
      <summary>全部交易统计 · {performance.count} 笔卖出</summary>
      <div className={css.grid}>
        <Figure label="平均持有">{performance.avgDays===null?'—':performance.avgDays.toFixed(1)+' 天'}</Figure>
        <Figure label="平均盈亏比">{performance.payoff?.toFixed(2)??'—'}</Figure>
        <Figure label="卖出胜率">{pct(performance.winRate)}</Figure>
        <Figure label="最长连亏">{performance.count?performance.worst+' 笔':'—'}</Figure>
      </div>
      <p>按每笔卖出统计，包含部分卖出。持有天数按买入股数加权后逐笔取平均。平均盈亏比为盈利笔均值除以亏损笔平均绝对值，样本不足留空。</p>
    </details>
    {plan && plan.day>=report.start && plan.day<=report.end && plan.orders.length>0 && <ExecutionReview plan={plan} feed={orderFeed}/>}
  </section>;
}

function Comparison({points}:{points:Stats['points']}){
  const [data,setData]=useState<Paper|null>(null);
  const [failed,setFailed]=useState(false);
  const [attempt,retry]=useState(0);
  useEffect(()=>{
    let ignore=false;
    void api<Paper|{pending:true}>('performance?origin=schwab').then(result=>{
      if(!ignore)setData('pending' in result?null:result);
    }).catch(()=>{if(!ignore)setFailed(true);});
    return ()=>{ignore=true;};
  },[attempt]);
  const comparison=useMemo(()=>data?.origin?commonRisk(points,data.points):null,[data,points]);
  const names={hold:'长持',rules:'纯量化',ai:'量化 + AI'};
  if(failed)return <button type="button" className="text-button" onClick={()=>{setFailed(false);retry(n=>n+1);}}>读取失败，点击重试</button>;
  if(!comparison)return <p>等待嘉信持仓模拟盘与实盘至少两个共同的完整收盘日。</p>;
  return <>
    <p>美东 {comparison.start} 至 {comparison.end} · {comparison.count} 个共同收盘日。以首次共同收盘为基准。模拟取嘉信持仓起点，后续独立运行。</p>
    <div className={css.grid}>
      <Figure label="实盘最大回撤">{pct(comparison.live)}</Figure>
      {comparison.simulated.map(p=><Figure key={p.key} label={names[p.key]+'最大回撤'}>{pct(p.worst)}</Figure>)}
    </div>
  </>;
}

export function RiskPanel({stats,managed}:{stats:Stats;managed?:boolean}){
  const [shock,move]=usePageState('review-panels.shock',-5);
  const [cashCurve,setCashCurve]=usePageState('review-panels.cash',false);
  const [compare,show]=useState(false);
  const {b,points}=stats;
  const {risk,usage,from,continuous}=useMemo(()=>portfolioRisk(points),[points]);
  const held=b.positions.filter(p=>p.shares>0).sort((a,b)=>(b.marketValue??0)-(a.marketValue??0));
  const largest=held[0];
  const delta=b.marketValue===null?null:b.marketValue*shock/100;
  return <section className="card" aria-label="组合风险">
    <div className={css.head}><h2>组合风险</h2><small>当前持仓 {held.length} 只</small></div>
    {stats.closeDay&&<p className={css.note}>持仓市值按美东 {stats.closeDay} 收盘价估算。</p>}
    <div className={css.grid}>
      <Figure label="持仓占净值">{pct(allocation(b))}</Figure>
      <Figure label={(largest?.symbol??'第一持仓')+' 占持仓市值'}>
        {pct(b.marketValue && largest?.marketValue!=null?100*largest.marketValue/b.marketValue:null)}
      </Figure>
      <Figure label="最大回撤">{pct(risk?.worst)}</Figure>
      <Figure label="距净值高点">{pct(risk?.current)}</Figure>
    </div>
    <p className={css.note}>{risk?risk.peak?
      '高点 '+risk.peak+'，低点 '+risk.trough+'，'+(risk.recovered?'于 '+risk.recovered+' 收复，历时 '+risk.days+' 天。':'尚未收复。'):
      '有效观测期间未出现回撤。':'需要至少两个包含资金记录的连续有效估值。'}
      {!continuous&&from?'从 '+from+' 起统计。':''}</p>
    <details className={css.fold}>
      <summary>资金利用率与回撤口径</summary>
      <p>仓位按持仓市值除以净值。回撤使用剔除出入金影响的日末估算净值，假定存款在期初、提款在期末。遇到估值缺口后重新起算，不含日内高低点。</p>
      <div className="range-picker" role="group" aria-label="资金利用率曲线">
        <button type="button" aria-pressed={!cashCurve} onClick={()=>setCashCurve(false)}>持仓占净值</button>
        <button type="button" aria-pressed={cashCurve} onClick={()=>setCashCurve(true)}>现金占净值</button>
      </div>
      <ProfitChart curve={cashCurve?points.map(p=>({day:p.day,n:p.totalAssets && p.totalAssets>0 && p.cash!==null ? p.cash/p.totalAssets*100 : null})):usage}
        compact metric="rate" label={cashCurve?'现金占净值变化':'持仓占净值变化'}/>
    </details>
    <details className={css.fold}>
      <summary>持仓涨跌情景</summary>
      <p>假设所有股票同幅变动，现金保持不变，未计新增交易费用。</p>
      <label className={css.scenario}>假设涨跌 {shock>0?'+':''}{shock}%
        <input type="range" min="-30" max="30" step="1" value={shock} onChange={e=>move(Number(e.target.value))}/>
      </label>
      <div className={css.grid}>
        <Figure label="持仓市值变化"><Gain amount={delta}/></Figure>
        <Figure label="情景净值">{usd(b.totalAssets!==null&&delta!==null?b.totalAssets+delta:null)}</Figure>
      </div>
    </details>
    {managed && <details className={css.fold} onToggle={e=>show(e.currentTarget.open)}>
      <summary>实盘与模拟盘回撤对比 <Icon name="chart" size={16}/></summary>
      {compare&&<Comparison points={points}/>}
    </details>}
  </section>;
}
