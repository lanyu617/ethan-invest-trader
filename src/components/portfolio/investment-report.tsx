import { useMemo } from 'react';
import { usePageState } from '../../hooks/use-page-state';
import type { Entry } from '../../portfolio';
import { formatters } from '../../lib/format';
import { investmentReport, reportKeys, windowNames, type ReportWindow } from '../../lib/portfolio-report';
import type { portfolioStats } from '../../lib/portfolio-stats';
import { Figure, Gain } from './review-panels';
import { signed } from './shared';
import { ReportHighlights } from './report-highlights';
import analytics from './portfolio-analytics.module.css';
import css from './analysis.module.css';
import review from './review.module.css';

const {usd,pct}=formatters(false);
type Report=NonNullable<ReturnType<typeof investmentReport>>;
const periodList:ReportWindow[]=['day','month','year','all'];

function download(report:Report,scope:ReportWindow){
  const {start,end,flow}=report;
  const lines=[
    'ETHAN Trader · 投资'+(scope==='all'?'总览':windowNames[scope]),
    start+' 至 '+end+'（美东） · 美元',
    '期末估算净值 '+usd(report.lastAssets)+'，净入金 '+usd(report.net),
    '区间损益 '+usd(report.total)+'，净值回报 '+pct(report.nav)+'，时间加权回报 '+pct(report.twr)+'，资金加权年化回报 '+pct(report.xirr),
    '已实现 '+usd(flow.realized)+'，浮盈亏变化 '+usd(report.change)+'，分红与调整 '+usd(flow.income),
    '买入 '+flow.buys+' 笔，卖出 '+flow.sold.length+' 笔，卖出胜率 '+pct(flow.stats.winRate)+'，费用 '+usd(flow.fees),
    '估值点 '+report.days+' 个，含缺口 '+report.gaps+' 个。缺少估值或资金记录时，相应指标留空。','',
    '个股贡献 · 按期末持仓状态',
    ...report.rows.map(r=>[
      r.symbol,r.closed?'已清仓':'持有中','盈亏 '+usd(r.pnl),'贡献 '+pct(r.contribution),
      '已实现 '+usd(r.realized),'浮盈亏变化 '+usd(r.change),'分红 '+usd(r.dividends),
      '费用 '+usd(r.fees),'卖出胜率 '+pct(r.stats.winRate),'平均持有 '+(r.stats.avgDays===null?'—':r.stats.avgDays.toFixed(1)+' 天'),
    ].join(' · ')),
    '未分配的现金调整及分红 '+usd(report.neutral),'',
    '净值回报按期初净值加累计入金计算。时间加权回报按日连乘，资金加权回报按 365 天年化，不足 30 天留空。',
    '费用已计入盈亏。贡献为个股盈亏占区间净盈亏的比例。盘中估值会更新。',
  ];
  const link=document.createElement('a');
  link.download='ETHAN-'+scope+'-'+start+'-'+end+'.txt';
  link.href=URL.createObjectURL(new Blob(['\ufeff',lines.join('\r\n')],{type:'text/plain;charset=utf-8'}));
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),3000);
}

function Contributions({report}:{report:Report}){
  const [status,setStatus]=usePageState('report.status','all');
  const rows=report.rows.filter(r=>status==='all'||r.closed===(status==='closed'));
  const largest=Math.max(.01,...rows.map(r=>Math.abs(r.pnl??0)));
  return <>
    <div className={css.heading}>
      <h3>个股收益贡献</h3>
      <select aria-label="期末持仓状态" value={status} onChange={e=>setStatus(e.target.value)}>
        <option value="all">全部股票</option><option value="held">持有中</option><option value="closed">已清仓</option>
      </select>
    </div>
    {rows.length?<div className={css.contributors}>{rows.map(row=><details key={row.symbol}>
      <summary>
        <span><b>{row.symbol}</b> <small>{row.closed?'已清仓':'持有中'}</small></span>
        <span><Gain amount={row.pnl}/><small>贡献 {pct(row.contribution)}</small></span>
        <i><span style={{width:(100*Math.abs(row.pnl??0)/largest)+'%',background:(row.pnl??0)<0?'var(--negative)':'var(--positive)'}}/></i>
      </summary>
      <div className={css.numbers}>
        <span>已实现 <Gain amount={row.realized}/></span>
        <span>浮盈亏变化 <Gain amount={row.change}/></span>
        <span>分红 {usd(row.dividends)}</span><span>费用 {usd(row.fees)}</span>
        <span>卖出 {row.stats.count} 笔</span><span>胜率 {pct(row.stats.winRate)}</span>
        <span>平均持有 {row.stats.avgDays===null?'—':row.stats.avgDays.toFixed(1)+' 天'}</span>
      </div>
    </details>)}</div>:<p className={css.note}>此区间没有符合条件的证券。</p>}
    {report.neutral!==0&&<p className={css.note}>未分配到个股的分红与现金调整 {usd(report.neutral)} · 贡献 {pct(report.neutralWeight)}</p>}
    <p className={css.note}>点选个股查看明细。贡献按个股盈亏除以区间净盈亏计算，净亏损时盈利为负贡献，净盈亏为零时留空。胜率和持有天数按区间内的卖出记录统计。</p>
  </>;
}

export function InvestmentReport({entries,stats,today,onReview}:{
  entries:Entry[];stats:ReturnType<typeof portfolioStats>;today:string;onReview:(day:string)=>void;
}){
  const [scope,setScope]=usePageState<ReportWindow>('report.scope','month');
  const [date,setDate]=usePageState('report.date','');
  const windows=useMemo(()=>reportKeys(stats.points,scope),[stats.points,scope]);
  const key=date&&windows.includes(date)?date:windows[0]??'';
  const data=useMemo(()=>investmentReport(entries,stats.sales,stats.points,key),[entries,stats,key]);
  function openCapital(){
    const panel=document.getElementById('capital-center');
    panel?.focus({preventScroll:true});
    panel?.scrollIntoView({block:'start'});
  }
  return <section className="card" aria-label="投资报告">
    <div className={css.heading}>
      <h2>投资报告</h2>
      <div className={analytics.links}>
        <button type="button" className="text-button" onClick={openCapital}>资金管理</button>
        {data && <button type="button" className="text-button" onClick={()=>download(data,scope)}>下载报告</button>}
      </div>
    </div>
    <div className={css.heading}>
      <div className="range-picker" role="group" aria-label="报告区间">{periodList.map(s=>
        <button type="button" key={s} aria-pressed={scope===s} onClick={()=>{setScope(s);setDate('');}}>{windowNames[s]}</button>)}
      </div>
      {scope!=='all' && windows.length>0 && <select aria-label="报告日期" value={key} onChange={e=>setDate(e.target.value)}>
        {windows.map(d=><option key={d} value={d}>{d}</option>)}
      </select>}
    </div>
    {data?<><p className={css.note}>{data.start} 至 {data.end} · 美东{data.end===today?' · 当日估算':''} · 按流水自动生成</p>
      <div className={review.grid}>
        <Figure label="区间盈亏"><Gain amount={data.total}/></Figure>
        <Figure label="净值回报">{signed(data.nav,false,true)}</Figure>
        <Figure label="时间加权 TWR">{signed(data.twr,false,true)}</Figure>
        <Figure label="资金加权年化 XIRR">{signed(data.xirr,false,true)}</Figure>
      </div>
      <div className={css.numbers}>
        <span>已实现 <Gain amount={data.flow.realized}/></span>
        <span>浮盈亏变化 <Gain amount={data.change}/></span>
        <span>分红与调整 {usd(data.flow.income)}</span>
        <span>净入金 {usd(data.net)}</span>
      </div>
      <p className={css.note}>买入 {data.flow.buys} 笔，卖出 {data.flow.sold.length} 笔，胜率 {pct(data.flow.stats.winRate)}。已计费用 {usd(data.flow.fees)}。</p>
      {data.gaps>0&&<p className={css.note}>区间有 {data.gaps} 个估值缺口。缺少期初或期末估值时不计算总收益。</p>}
      <details className={css.formula}>
        <summary>收益率与可用数据</summary>
        <p>净值回报按期初净值加累计入金计算，TWR 按每日回报连乘。XIRR 根据出入金日期年化，不足 30 天或现金流无法确定唯一结果时留空。基金和股票的费用已计入盈亏。</p>
      </details>
      {(scope==='year'||scope==='month')&&<ReportHighlights period={key} entries={entries} points={stats.points}
        report={data} onReview={onReview} onSelect={value=>{setScope(value.length===4?'year':'month');setDate(value);}}/>}
      <Contributions report={data}/>
    </>:<p className={css.note}>有有效的流水和估值记录后，将自动生成投资报告。</p>}
  </section>;
}
