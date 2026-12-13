'use client';

import { useEffect, useState, type PointerEvent } from 'react';
import { accounts, type PaperAccount, type PaperDetail, type PaperOrder, type Performance } from '../ai/performance-types';
import { api } from '../lib/client-api';
import { Icon } from './ui';
import css from './strategy-performance.module.css';

const labels={hold:'长持',rules:'纯量化',ai:'量化 + AI'};
const decisions={consider:'允许新增',observe:'观察',avoid:'暂缓新增',skipped:'跳过复核',failed:'复核未完成',disabled:'复核关闭',unavailable:'无可用判断'};
const kinds={core:'建底仓',market:'市价',limit:'限价',stop:'止盈'};
const states={open:'待成交',expired:'已到期',filled:'已成交',canceled:'已撤销',unknown:'待核实'};
const dollars=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const signed=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',signDisplay:'exceptZero'});
const east=new Intl.DateTimeFormat('zh-CN',{timeZone:'America/New_York',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const time=(at:string)=>Number.isFinite(Date.parse(at))?east.format(Date.parse(at)):'—';
const pct=(value:number,sign=false)=>(sign && value>=.005?'+':'')+Number(value.toFixed(2)).toFixed(2)+'%';
const tone=(value:number)=>value>0?'positive':value<0?'negative':'';
const shortDate=(day:string)=>day.slice(5).replace('-','/');
const dayStatus=(entry:{closed:boolean;incomplete:boolean})=>entry.incomplete?'数据不全':entry.closed?'已收盘':'盘中';
const rates=(equity:number,initial:number)=>(equity/initial-1)*100;

function Name({account}:{account:PaperAccount}) {
  return <span className={css.name}><i className={css[account]}/>{labels[account]}</span>;
}

function ReturnChart({points,initial}:Performance) {
  const [selected,setSelected]=useState<number|null>(null);
  const last=points.length-1;
  const index=Math.min(selected??last,last);
  const current=points[index];
  const values=points.flatMap(p=>accounts.map(key=>rates(p.equity[key],initial)));
  const max=Math.max(.01,...values),min=Math.min(-.01,...values);
  const x=(i:number)=>last?2+96*i/last:50;
  const y=(value:number)=>6+88*(max-value)/(max-min);
  const select=(n:number)=>setSelected(n>=last?null:Math.max(0,n));
  const at=(i:number,key:PaperAccount)=>rates(points[i].equity[key],initial);
  const inspect=(e:PointerEvent<HTMLDivElement>)=>{
    const rect=e.currentTarget.getBoundingClientRect();
    select(Math.round(((e.clientX-rect.left)/rect.width-.02)*last/.96));
  };
  return <>
    <div className={css.heading}>
      <h2>累计收益率</h2>
      <small>{current.day} · {dayStatus(current)}</small>
    </div>
    <div className={css.legend}>
      {accounts.map(key=><div key={key}><Name account={key}/><strong>{pct(at(index,key),true)}</strong></div>)}
    </div>
    <div className={css.chart}>
      <div className={css.plot} role="slider" tabIndex={0} aria-label="三组累计收益率"
        aria-valuemin={0} aria-valuemax={last} aria-valuenow={index}
        aria-valuetext={[current.day,dayStatus(current),...accounts.map(key=>labels[key]+pct(at(index,key),true))].join('，')}
        onKeyDown={e=>{
          const i=({ArrowRight:index+1,ArrowUp:index+1,ArrowLeft:index-1,ArrowDown:index-1,Home:0,End:last} as Record<string,number>)[e.key];
          if(i!==undefined) { e.preventDefault();select(i); }
        }}
        onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);inspect(e);}}
        onPointerMove={e=>{if(e.pointerType==='mouse'||e.currentTarget.hasPointerCapture(e.pointerId)) inspect(e);}}>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {[max,0,min].map(n=><line key={n} x1="0" x2="100" y1={y(n)} y2={y(n)}
            stroke={n===0?'#ccd3dd':'var(--line)'} strokeDasharray={n===0?'4 4':undefined} vectorEffect="non-scaling-stroke"/>)}
          {accounts.map(key=><path key={key} className={css[key]} fill="none" stroke="currentColor"
            strokeWidth={key==='ai'?2.5:2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke"
            d={points.map((p,i)=>(!i||p.incomplete||points[i-1].incomplete?'M':'L')+x(i)+','+y(at(i,key))).join(' ')}/>)}
          <line x1={x(index)} x2={x(index)} y1="0" y2="100" stroke="#9aa7bb" strokeDasharray="3 3" vectorEffect="non-scaling-stroke"/>
        </svg>
        {accounts.map(key=><i key={key} className={css[key]} style={{left:x(index)+'%',top:y(at(index,key))+'%'}}/>)}
      </div>
      <div className={css.axis} aria-hidden="true">
        {[max,...(y(0)>22&&y(0)<78?[0]:[]),min].map(n=><span key={n} style={{top:y(n)+'%'}}>{n===0?'0%':pct(n)}</span>)}
      </div>
    </div>
    <div className={css.dates}>
      <span>{shortDate(points[0].day)}</span>
      {last>2 && <span>{shortDate(points[Math.floor(last/2)].day)}</span>}
      {!!last && <span>{shortDate(points[last].day)}</span>}
    </div>
  </>;
}

function Compare({metrics}:Performance) {
  return <section className="card" aria-label="账户对比">
    <h2>账户对比</h2>
    <div className={css.compare}>
      {accounts.map(key=>{
        const m=metrics[key];
        return <div key={key}>
          <div className={css.row}><Name account={key}/><strong>{dollars.format(m.equity)}</strong>
            <strong className={tone(m.returnPct)}>{pct(m.returnPct,true)}</strong></div>
          <div className={css.stats}>
            <span>最大回撤 <b>{pct(m.drawdownPct)}</b></span>
            <span>资金利用率 <b>{pct(m.utilizationPct)}</b></span>
            <span>成交 <b>{m.trades} 笔</b></span>
          </div>
        </div>;
      })}
    </div>
  </section>;
}

function Attribution({attribution:a}: Performance) {
  return <section className="card" aria-label="AI 决策效果">
    <div className={css.heading}><h2>AI 决策效果</h2><small>对比纯量化</small></div>
    <div className={css.gain}>
      <strong className={tone(a.difference)}>{signed.format(a.difference)}</strong>
      <small>累计资产差</small>
    </div>
    <p className={css.meta}>复核 {a.reviews} 次 · 暂缓 {a.deferrals} 次</p>
    <div className={css.impacts}>
      <div><small>避免亏损 · {a.avoided} 次</small><strong>{dollars.format(a.avoidedUsd)}</strong></div>
      <div><small>错过盈利 · {a.missed} 次</small><strong>{dollars.format(a.missedUsd)}</strong></div>
    </div>
    <p className={css.meta}>按暂缓当天的收盘价，比较撤单和保留买单的盈亏。仅统计行情完整的收盘日。</p>
  </section>;
}

function Fill({order:o}:{order:PaperOrder}) {
  return <li>
    <div className={css.heading}>
      <span>{time(o.placedAt)} · {kinds[o.kind]}{o.kind!=='core'&&(o.side==='buy'?'买入':'卖出')}</span>
      <span>{states[o.status]}</span>
    </div>
    <p>{o.shares?o.shares+' 股':'待定股数'}{o.price!==null && ' × '+dollars.format(o.price)}</p>
    {o.fill && <small>{time(o.fill.at)} 成交 {dollars.format(o.fill.price)} · 费用 {dollars.format(o.fill.fee)}</small>}
    {o.ifKept && <small>若保留，{time(o.ifKept.at)} 可按 {dollars.format(o.ifKept.price)} 成交 · 撤单影响 {signed.format(o.ifKept.impact)}</small>}
    {o.ifKept===null && <small>若保留，收盘前也未触价</small>}
  </li>;
}

type Audit={detail:PaperDetail;bars:unknown[]};

async function loadDay(day:string) {
  const audit=await api<Audit>('performance?day='+encodeURIComponent(day));
  if(audit.detail?.day!==day || !Array.isArray(audit.bars)) throw Error('Missing trading day');
  return audit;
}

function Day({detail:d,audit}:{detail:PaperDetail;audit?:Audit}) {
  const [selected,setSelected]=useState<PaperAccount>('ai');
  const [state,setState]=useState<'ready'|'busy'|'failed'>('ready');
  const orders=d.orders.filter(o=>o.account===selected);
  const decision=d.decision;
  const download=async()=>{
    setState('busy');
    try {
      const data=audit??await loadDay(d.day);
      const href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
      const a=document.createElement('a');
      a.href=href;
      a.download='ETHAN_TQQQ_'+d.day+'.json';
      a.click();
      setTimeout(()=>URL.revokeObjectURL(href),1000);
      setState('ready');
    } catch { setState('failed'); }
  };
  return <div className={css.day}>
    <div className={css.heading}>
      <p className={css.meta}>美东 {time(d.asOf)} · TQQQ {dollars.format(d.price)} · {dayStatus(d)}</p>
      <button type="button" className="text-button" disabled={state==='busy'} onClick={download}>
        <Icon name="download" size={15}/>{state==='busy'?'准备中…':state==='failed'?'重新下载':'审计 JSON'}
      </button>
    </div>
    {d.note && <p className={css.meta}>{d.note}</p>}
    {decision && <div className={css.decision}>
      <strong>{time(decision.at)} · {decisions[decision.verdict]}</strong>
      {decision.model && <small> · {decision.model}</small>}
      {decision.reason && <p>{decision.reason}</p>}
      <p>{decision.canceled?'撤销 '+decision.canceled+' 笔买单':
        decision.applied && decision.verdict!=='consider' && d.orders.some(o=>o.account==='ai' && o.status==='unknown')?'等待核对撤单前的行情':
        decision.applied?'未撤销买单':'按量化规则模拟'}
        {d.impact!==null && !d.incomplete && d.closed && ' · 当日影响 '+signed.format(d.impact)}</p>
    </div>}
    <div className={css.picker} role="group" aria-label="查看模拟委托">
      {accounts.map(account=><button type="button" key={account} aria-pressed={account===selected} onClick={()=>setSelected(account)}>
        {labels[account]}
      </button>)}
    </div>
    <div className={css.stats}>
      <span>净值 <b>{dollars.format(d.equity[selected])}</b></span>
      <span>现金 <b>{dollars.format(d.cash[selected])}</b></span>
      <span>持仓 <b>{d.shares[selected]} 股</b></span>
    </div>
    {orders.length?<ul aria-label={labels[selected]+'委托'}>{orders.map((order,i)=><Fill key={i} order={order}/>)}</ul>
      :<p className={css.meta}>当日无委托</p>}
  </div>;
}

function OlderDay({day}:{day:string}) {
  const [audit,setAudit]=useState<Audit|null>(null);
  const [failed,setFailed]=useState(false);
  const [retry,setRetry]=useState(0);
  useEffect(()=>{
    let stop=false;
    setFailed(false);
    void loadDay(day).then(data=>{if(!stop)setAudit(data);}).catch(()=>{if(!stop)setFailed(true);});
    return ()=>{stop=true;};
  },[day,retry]);
  if(audit) return <Day detail={audit.detail} audit={audit}/>;
  return failed?<div className={css.heading}><p role="alert">暂时无法读取记录。</p>
    <button type="button" className="text-button" onClick={()=>setRetry(n=>n+1)}>重试</button>
  </div>:<p role="status">正在读取记录…</p>;
}

function DailyLog({details,points}:Performance) {
  const [day,setDay]=useState('');
  const [archive,setArchive]=useState('');
  const recent=new Set(details.map(d=>d.day));
  const older=points.filter(p=>!recent.has(p.day)).reverse();
  return <section className="card" aria-label="每日记录">
    <div className={css.heading}><h2>每日记录</h2><small>{archive?'历史记录':'最近 '+details.length+' 个交易日'} · 美东</small></div>
    {!!older.length && <select aria-label="查看历史交易日" className={css.archive} value={archive}
      onChange={e=>setArchive(e.target.value)}>
      <option value="">最近 {details.length} 个交易日</option>
      <optgroup label="更早的记录">{older.map(p=><option key={p.day} value={p.day}>{p.day}</option>)}</optgroup>
    </select>}
    {archive?<OlderDay key={archive} day={archive}/>:details.map(d=><details key={d.day} className={css.entry} open={day===d.day}>
      <summary onClick={e=>{e.preventDefault();setDay(day===d.day?'':d.day);}}>
        <span>{d.day}</span>
        <span>{d.incomplete?'数据不全':d.decision?decisions[d.decision.verdict]:d.closed?'未复核':'待复核'}</span>
        <span>{d.orders.filter(o=>o.fill).length} 笔成交</span>
      </summary>
      {day===d.day && <Day detail={d}/>}
    </details>)}
  </section>;
}

function Assumptions({initial,version}:Performance) {
  return <details className={'card '+css.method}>
    <summary>模拟规则</summary>
    <p>三组各从 {dollars.format(initial)} 起步。每日按持仓市值占净值的比例计算资金利用率，再取均值。</p>
    <p>长持组首次尽量买入整股。两组量化各留一成建底仓，余款按五档策略滚动。</p>
    <p>AI 组复用实际账户的定时复核。仅在 AI 主动建议暂缓新增时撤销未成交的低接单。未取得有效判断时沿用量化规则。</p>
    <p>挂单和撤单从下一个完整分钟生效。触价按整单成交估算，单边费用 0.1%。不含分红、税费和 AI 调用费。</p>
    <small>{version}</small>
  </details>;
}

export function StrategyPerformance() {
  const [data,setData]=useState<Performance|null>(null);
  const [busy,setBusy]=useState(true);
  const [error,setError]=useState(false);
  const [refresh,setRefresh]=useState(0);
  useEffect(()=>{
    let stop=false;
    setBusy(true);setError(false);
    void api<Performance>('performance').then(result=>{
      if(!stop)setData(result);
    }).catch(()=>{if(!stop)setError(true);}).finally(()=>{if(!stop)setBusy(false);});
    return ()=>{stop=true;};
  },[refresh]);
  const count=data?.points.length??0;
  return <section aria-label="策略表现" aria-busy={busy} className={css.panel}>
    <div className={css.heading}>
      <div><h2>策略表现</h2><span className={css.badge}>TQQQ 模拟</span></div>
      <button type="button" className="text-button" onClick={()=>setRefresh(n=>n+1)} disabled={busy}>
        <Icon name="refresh" size={15}/>{error?'重试':'刷新'}
      </button>
    </div>
    {error && <p className="notice" role="alert">暂时无法更新策略表现。</p>}
    {!data && busy && <p role="status">正在读取模拟记录…</p>}
    {data && (count===0?<section className={'card '+css.empty}>
      <Icon name="chart" size={32}/>
      <h2>等待首个交易日</h2>
      <p>长持、纯量化、量化 + AI 三组各以 {dollars.format(data.initial)} 起步，首笔行情到达后显示表现。</p>
      <Assumptions {...data}/>
    </section>:<>
      {data.gaps>0 && <p className="notice">有 {data.gaps} 个交易日行情不完整，模拟成交和收益可能有偏差。</p>}
      <div className={css.layout}>
        <div>
          <section className="card"><ReturnChart {...data}/></section>
          <Compare {...data}/>
        </div>
        <div>
          <Attribution {...data}/>
          <Assumptions {...data}/>
          {!!data.details.length && <DailyLog {...data}/>}
        </div>
      </div>
    </>)}
  </section>;
}
