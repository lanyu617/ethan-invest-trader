import { useEffect, useMemo, useState } from 'react';
import { usePageState } from '../../hooks/use-page-state';
import type { Performance, PaperPoint } from '../../ai/performance-types';
import { api } from '../../lib/client-api';
import { benchmarkComparison, benchLabels, type Benchmark, type Valuation } from '../../lib/portfolio-returns';
import type { Market } from '../../portfolio';
import { signed, tone } from './shared';
import css from './analysis.module.css';

const palette={live:'#185adb',TQQQ:'#ce6e0e',QQQ:'#7d49c6',SPY:'#277455',rules:'#9f425b',ai:'#078396'};
const choices:Benchmark[]=['TQQQ','QQQ','SPY','rules','ai'];
const pct=(n:number|null)=>n===null?'—':n.toFixed(2)+'%';
const empty:PaperPoint[]=[];

function ComparisonChart({data}:{data:NonNullable<ReturnType<typeof benchmarkComparison>>}){
  const {days,rows}=data;
  const [selected,select]=useState('');
  const index=days.includes(selected)?days.indexOf(selected):days.length-1;
  const {high,low,lines,zero}=useMemo(()=>{
    const values=rows.flatMap(r=>r.values);
    const max=Math.max(0,...values),min=Math.min(0,...values);
    const padding=Math.max(.01,(max-min)*.08);
    const high=max+padding,low=min-padding;
    const y=(n:number)=>160*(high-n)/(high-low);
    return {high,low,zero:y(0),lines:[...rows].reverse().map(row=>({
      key:row.key,
      d:row.values.map((point,i)=>(i?'L':'M')+(i*400/(days.length-1)).toFixed(2)+' '+y(point).toFixed(2)).join(''),
    }))};
  },[rows,days]);
  return <>
    <div className={css.graph} onPointerMove={e=>{
      if(e.pointerType==='touch'&&!e.buttons)return;
      const rect=e.currentTarget.getBoundingClientRect();
      select(days[Math.min(days.length-1,Math.max(0,Math.round((e.clientX-rect.left)*(days.length-1)/rect.width)))]);
    }}>
      <svg viewBox="0 0 400 160" preserveAspectRatio="none" aria-label="同期累计收益率走势" role="img">
        <path d="M0 1H400M0 80H400M0 159H400M100 0V160M200 0V160M300 0V160" stroke="#e6ebf4" vectorEffect="non-scaling-stroke"/>
        <line x1="0" x2="400" y1={zero} y2={zero} stroke="#94a3b8" strokeDasharray="4 3"/>
        {lines.map(line=><path key={line.key} d={line.d} stroke={palette[line.key]} fill="none"
          strokeWidth={line.key==='live'?2.5:1.7} vectorEffect="non-scaling-stroke" strokeLinejoin="round"/>)}
        <path d={'M'+(400*index/(days.length-1))+' 0V160'} stroke="#64748b" strokeDasharray="3 3"/>
      </svg>
      <span>{pct(high)}</span><span>{pct(low)}</span>
    </div>
    <input aria-label="对比日期" aria-valuetext={days[index]} className={css.scrub} type="range" min={0} max={days.length-1}
      value={index} onChange={e=>select(days[Number(e.target.value)])}/>
    <div className={css.inspection}>
      <time>{days[index]}</time>
      {rows.map(row=><span key={row.key} style={{color:palette[row.key]}}>{benchLabels[row.key]} {signed(row.values[index],false,true)}</span>)}
    </div>
    <div className={css.matrix}>
      <div><small>全期表现</small><small>收益率</small><small>最大回撤</small><small>年化波动</small></div>
      {rows.map(row=><div key={row.key}>
        <b style={{color:palette[row.key]}}>{benchLabels[row.key]}</b>
        <span className={tone(row.gain,false)}>{signed(row.gain,false,true)}</span><span>{pct(row.drawdown)}</span><span>{pct(row.volatility)}</span>
        {row.key!=='live'&&<small>实盘超额 {row.excess>0?'+':''}{row.excess.toFixed(2)} 个百分点</small>}
      </div>)}
    </div>
  </>;
}

export function BenchmarkPanel({points,market,managed}:{points:Valuation[];market:Market|null;managed?:boolean}){
  const [selected,setSelected]=usePageState<Benchmark[]>('benchmark.keys',['TQQQ']);
  const [count,range]=usePageState('benchmark.horizon',90);
  const [paper,update]=useState<PaperPoint[]|null>(null);
  const [failed,fail]=useState(false);
  const [attempt,retry]=useState(0);
  const needs=!!managed && (selected.includes('rules')||selected.includes('ai'));
  const last=points.at(-1)?.day;
  useEffect(()=>{
    if(!needs)return;
    let stale=false;
    update(null);
    fail(false);
    void api<Performance|{pending:true}>('performance?origin=schwab').then(result=>{
      if(!stale)update('pending' in result||!result.origin?[]:result.points);
    }).catch(()=>{if(!stale)fail(true);});
    return ()=>{stale=true;};
  },[needs,attempt,last]);
  const comparison=useMemo(()=>benchmarkComparison(points,market,paper??empty,selected,count),
    [points,market,paper,selected,count]);
  return <section className="card" aria-label="实盘与基准对比">
    <div className={css.heading}>
      <h2>实盘与基准</h2>
      <select aria-label="基准对比区间" value={count} onChange={e=>range(Number(e.target.value))}>
        {[30,90,252,0].map(n=><option value={n} key={n}>{n?'近 '+n+' 日':'全部同期'}</option>)}
      </select>
    </div>
    <div className={css.choices} role="group" aria-label="对照曲线">
      {choices.filter(k=>managed||!['rules','ai'].includes(k)).map(key=>{
        const active=selected.includes(key);
        return <button type="button" key={key} aria-pressed={active} onClick={()=>
          setSelected(previous=>active?previous.filter(k=>k!==key):[...previous,key])}>
          <i style={{background:active?palette[key]:undefined}}/>{benchLabels[key]}
        </button>;
      })}
    </div>
    {needs && (failed||paper?.length===0)?<p className={css.note}>{failed?'模拟盘读取失败。':'嘉信持仓起点的模拟盘暂无记录。'}
      <button type="button" className="text-button" onClick={()=>retry(n=>n+1)}>重新读取</button></p>:
    needs && !paper?<p className={css.note} role="status">正在读取模拟盘…</p>:
    comparison?<><p className={css.note}>{comparison.days[0]} 至 {comparison.days.at(-1)} · 共 {comparison.days.length-1} 个收益区间
      {comparison.cut?' · 从最近连续可比日开始':''}</p>
      <ComparisonChart data={comparison}/></>:<p className={css.note}>需要入金记录和至少两个连续、完整的共同收盘日。可取消部分对照曲线后再试。</p>}
    <details className={css.formula}>
      <summary>比较口径</summary>
      <p>所有曲线以首个共同收盘为零点。实盘按每日净值计算时间加权收益，计入交易费用和分红。ETF 按价格计算长持收益，不含分红。量化使用嘉信持仓起点的独立模拟净值，未另扣 AI 服务费。</p>
      <p>最大回撤从区间内高点计算。年化波动为至少两个每日收益率的样本标准差乘以 √252。盘中和缺价记录不参与比较。</p>
    </details>
  </section>;
}
