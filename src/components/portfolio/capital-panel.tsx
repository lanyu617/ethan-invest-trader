import { useMemo } from 'react';
import { usePageState } from '../../hooks/use-page-state';
import { capitalHistory, fundingLedger } from '../../lib/portfolio-analytics';
import type { Valuation } from '../../lib/portfolio-returns';
import type { Entry } from '../../portfolio';
import { formatters } from '../../lib/format';
import { Figure, Gain } from './review-panels';
import { ProfitChart } from './profit-chart';
import analysis from './analysis.module.css';
import review from './review.module.css';
import css from './portfolio-analytics.module.css';

const {pct,usd}=formatters(false);
const curves={invested:'净投入',profit:'累计盈亏',assets:'资产净值'} as const;

function MonthlyCash({ledger}:{ledger:ReturnType<typeof fundingLedger>}){
  const [selected,select]=usePageState('capital.month','');
  const month=ledger.months.find(row=>row.month===selected);
  const value=month??ledger;
  return <details className={review.fold}>
    <summary>每月资金收支与费用</summary>
    <div className={analysis.heading}>
      <select aria-label="资金收支月份" value={month?.month??''} onChange={e=>select(e.target.value)}>
        <option value="">全部月份</option>
        {ledger.months.map(row=><option key={row.month}>{row.month}</option>)}
      </select>
      <small>共 {value.transactions} 笔资金与成交流水</small>
    </div>
    <div className={review.grid}>
      <Figure label="当期净入金"><Gain amount={value.net}/></Figure>
      <Figure label="现金净变化"><Gain amount={value.cashChange}/></Figure>
    </div>
    <dl className={css.list}>
      <div><dt>入金</dt><dd>{usd(value.deposits)}</dd></div>
      <div><dt>出金</dt><dd>{usd(value.withdrawals)}</dd></div>
      <div><dt>买入支出</dt><dd>{usd(value.bought)}</dd></div>
      <div><dt>卖出净额</dt><dd>{usd(value.sold)}</dd></div>
      <div><dt>净分红</dt><dd>{usd(value.dividends)}</dd></div>
      <div><dt>利息</dt><dd>{usd(value.interest)}</dd></div>
      <div><dt>融资利息</dt><dd>{usd(value.margin)}</dd></div>
      <div><dt>现金调账</dt><dd>{usd(value.adjustment)}</dd></div>
      <div><dt>未分类 · {value.unclassified} 笔</dt><dd>{usd(value.unknown)}</dd></div>
      <div><dt>已计费用</dt><dd>{usd(value.fees)}</dd></div>
    </dl>
    <p>收支按美东流水日期统计。买卖净额和分红已扣费用。利息和分红只统计明确标注的流水，类型不明的金额计入未分类。</p>
  </details>;
}

export function CapitalPanel({entries,points}:{entries:Entry[];points:Valuation[]}){
  const ledger=useMemo(()=>fundingLedger(entries),[entries]);
  const timeline=useMemo(()=>capitalHistory(points,ledger.transfers),[points,ledger]);
  const [metric,pick]=usePageState<keyof typeof curves>('capital.metric','invested');
  const curve=timeline[metric];
  const funded=ledger.transfers.size>0;
  return <section className={'card '+css.anchor} id="capital-center" aria-label="资金管理" tabIndex={-1}>
    <div className={analysis.heading}><h2>资金管理</h2><small>全部历史 · 美元</small></div>
    {ledger.transactions?<><div className={review.grid}>
      <Figure label="累计净投入">{usd(funded?ledger.net:null)}</Figure>
      <Figure label="本金回收进度">{pct(ledger.recovery)}</Figure>
      <Figure label="累计入金">{usd(funded?ledger.deposits:null)}</Figure>
      <Figure label="累计出金">{usd(funded?ledger.withdrawals:null)}</Figure>
      {ledger.recovery!==null&&<div className={css.track} aria-hidden="true"><i style={{width:Math.min(100,ledger.recovery)+'%'}}/></div>}
    </div>
    <p className={analysis.note}>{ledger.recovery===null?'缺少入金记录，无法计算回收进度。':'回收进度按累计出金除以累计入金计算，出金可能含盈利。'}</p>
    <div className={css.line}>
      <Figure label="平均资金使用率">{pct(timeline.averageUsage)}</Figure>
      <Figure label="资金闲置天数">{timeline.observed?timeline.idle+' / '+timeline.observed+' 天':'—'}</Figure>
    </div>
    <div className={'range-picker '+css.picker} role="group" aria-label="资金曲线">
      {(Object.keys(curves) as (keyof typeof curves)[]).map(key=><button key={key} type="button"
        onClick={()=>pick(key)} aria-pressed={metric===key}>{curves[key]}</button>)}
    </div>
    {curve.length?<ProfitChart key={metric} curve={curve} label={curves[metric]+'变化'} compact metric="amount"/>:
      <p className={analysis.note}>{metric==='invested'?'暂无出入金记录。':'暂无可用估值。'}</p>}
    <details className={analysis.formula}>
      <summary>资金使用率与闲置天数如何计算</summary>
      <p>按美东已收盘、持仓估值完整且净值为正的交易日统计。使用率为持仓市值占净值的日均比例，融资时可能超过 100%。日末空仓计为闲置一天。</p>
      <p>净投入曲线按入金减出金计算，包含休市日收支。盈亏及资产净值沿用日估值，盘中数据为估算。</p>
    </details>
    <MonthlyCash ledger={ledger}/></>:<p className={analysis.note}>有资金或成交流水后显示资金变化。</p>}
  </section>;
}
