import { useMemo, useState } from 'react';
import { usePageState } from '../../hooks/use-page-state';
import { formatters } from '../../lib/format';
import { monthlyActivity, tradingBehavior } from '../../lib/portfolio-analytics';
import type { Valuation } from '../../lib/portfolio-returns';
import { tradeDay, type Entry, type Sale } from '../../portfolio';
import { Figure, Gain } from './review-panels';
import analysis from './analysis.module.css';
import review from './review.module.css';
import css from './portfolio-analytics.module.css';

const {pct}=formatters(false);
const lengthLabel=(n:number|null)=>n===null?'—':n.toFixed(1)+' 天';

function GroupStats({name,groups}:{name:string;groups:ReturnType<typeof tradingBehavior>['holding']}){
  return <table className={css.table} aria-label={name+'统计'}>
    <thead><tr><th scope="col">{name}</th><th scope="col">卖出</th><th scope="col">胜率</th><th scope="col">平均盈亏</th></tr></thead>
    <tbody>{groups.map(row=><tr key={row.label}>
      <th scope="row">{row.label}</th><td>{row.count}</td><td>{pct(row.winRate)}</td>
      <td><Gain amount={row.average}/></td>
    </tr>)}</tbody>
  </table>;
}

export function BehaviorPanel({entries,sales,points}:{entries:Entry[];sales:Sale[];points:Valuation[]}){
  const [selected,select]=usePageState('behavior.year','');
  const [mode,setMode]=usePageState('behavior.mode','hold');
  const [showFrequency,toggleFrequency]=useState(false);
  const years=useMemo(()=>[...new Set(entries.filter(e=>e.kind==='sell'||e.kind==='buy')
    .map(e=>tradeDay(e).slice(0,4)))].sort().reverse(),[entries]);
  const year=years.includes(selected)?selected:'';
  const result=useMemo(()=>tradingBehavior(entries,sales,year),[entries,sales,year]);
  const months=useMemo(()=>showFrequency?monthlyActivity(entries,points,year,result.activity):[],[entries,points,year,result,showFrequency]);
  const max=Math.max(1,...months.map(m=>m.buys+m.sells));
  const hold=mode==='hold';
  return <section className="card" aria-label="交易行为分析">
    <div className={analysis.heading}>
      <h2>交易行为分析</h2>
      {years.length>0&&<select value={year} aria-label="交易行为年份" onChange={e=>select(e.target.value)}>
        <option value="">全部年份</option>{years.map(y=><option key={y} value={y}>{y} 年</option>)}
      </select>}
    </div>
    {result.count>0?<><div className={review.grid}>
      <Figure label={'平均盈利 · '+result.wins+' 笔'}><Gain amount={result.averageGain}/></Figure>
      <Figure label={'平均亏损 · '+result.losses+' 笔'}><Gain amount={result.averageLoss}/></Figure>
      <Figure label="盈利平均持有">{lengthLabel(result.gainDays)}</Figure>
      <Figure label="亏损平均持有">{lengthLabel(result.lossDays)}</Figure>
      <Figure label="最长连续盈利">{result.best} 笔</Figure>
      <Figure label="最长连续亏损">{result.worst} 笔</Figure>
    </div>
    <div className="range-picker" role="group" aria-label="成交分组">
      <button type="button" onClick={()=>setMode('hold')} aria-pressed={hold}>持有周期</button>
      <button type="button" onClick={()=>setMode('session')} aria-pressed={!hold}>卖出时段</button>
    </div>
    <GroupStats name={hold?'持有周期':'卖出时段'} groups={hold?result.holding:result.sessions}/>
    <p className={analysis.note}>{hold?'持有天数按买入股数加权，24 小时为一天。':
      '按美东时间区分开盘首小时、盘中、收盘前一小时和盘前盘后，提前收盘日按实际收盘时间划分。仅有日期的记录标为时段未知。'}</p>
    <p className={analysis.note}>共 {result.count} 笔卖出，含分批卖出。盈亏已计费用，持平计入样本并中断连胜或连亏。</p>
    </>:<p className={analysis.note}>有卖出记录后显示盈亏及持有时间。</p>}
    {years.length>0&&<details className={review.fold} onToggle={e=>toggleFrequency(e.currentTarget.open)}>
      <summary>每月交易频率与收益</summary>
      {showFrequency&&<div className={review.scroll}>
        <table className={css.table+' '+css.months} aria-label="月度交易频率">
          <thead><tr><th scope="col">美东月份</th><th scope="col">买 / 卖</th><th scope="col">已实现</th><th scope="col">月盈亏</th></tr></thead>
          <tbody>{months.map(m=><tr key={m.key}>
            <th scope="row">{m.key}<span className={css.track} aria-hidden="true"><i style={{width:(m.buys+m.sells)/max*100+'%'}}/></span></th>
            <td>{m.buys} / {m.sells}</td><td><Gain amount={m.sells?m.profit:null}/></td>
            <td><Gain amount={m.pnl}/></td>
          </tr>)}</tbody>
        </table>
      </div>}
      <p>蓝条表示当月买卖总笔数。已实现按卖出流水统计，月盈亏还包含浮盈亏变化、分红及调整。缺少期初或期末估值时留空。</p>
    </details>}
  </section>;
}
