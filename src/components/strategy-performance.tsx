'use client';

import { legs, type Leg } from '../ai/intraday-paper';
import { labKeys, labNames, labRules, labStats, seed, type LabKey } from '../ai/strategy-lab';
import { HistoryComparison, type ReviewSort } from './history-comparison';
import { ResearchStudyV2 } from './research-study-v2';
import { commonLab } from '../ai/strategy-review';
import { LiveComparison, ReviewContext, Trials, type ReviewScope } from './strategy-review';
import { sourceReasons, supportsResearch, viewedWindows, watchHistory, type HistoryResult } from './research-history';
import { minuteSlot } from '../ai/derivative-clock';
import { newYorkDay } from '../ai/market-clock.mjs';
import { createContext, useContext, useEffect, useMemo, useState, type PointerEvent, type ReactNode } from 'react';
import { accounts, type PaperAccount, type PaperDetail, type PaperOrder, type PaperOrigin, type MinuteStatus, type Performance } from '../ai/performance-types';
import { derivativeKeys, type DerivativeKey, type DerivativePerformance, type DerivativeState, type DerivativeTick } from '../ai/derivative-types';
import { api, ApiError } from '../lib/client-api';
import { beijingTime } from '../lib/format';
import { Icon } from './ui';
import { CheckStatus, ReviewImpact, StrategyBoard } from './strategy-insights';
import type { observationCoverage } from '../server/observation-coverage';
import css from './strategy-performance.module.css';

const Snapshot=createContext(false);
const labels={stock:'强势股',...labNames,hold:'长持',rules:'纯量化',ai:'量化 + AI',option:'临期期权',future:'微型期货'};
const allAccounts=[...accounts,...derivativeKeys];
type Account=PaperAccount|DerivativeKey|LabKey|Leg;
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

function Name({account}:{account:Account}) {
  return <span className={css.name}><i className={css[account]}/>{labels[account]}</span>;
}

type ChartPoint<K extends Account> = {
  day:string; closed:boolean; equity:Record<K,number>; incomplete:boolean|Record<K,boolean>;
};
function ReturnChart<K extends Account>({series,points,initial,label,title='累计收益率'}:{
  series:readonly K[]; points:ChartPoint<K>[]; initial:number|Record<K,number>; label:string; title?:string;
}) {
  const [selected,setSelected]=useState<number|null>(null);
  const last=points.length-1;
  const index=Math.min(selected??last,last);
  const current=points[index];
  const at=(i:number,key:K)=>rates(points[i].equity[key],typeof initial==='number'?initial:initial[key]);
  const gap=(p:ChartPoint<K>,key:K)=>typeof p.incomplete==='boolean'?p.incomplete:p.incomplete[key];
  const status=dayStatus({closed:current.closed,incomplete:series.some(k=>gap(current,k))});
  const values=points.flatMap((_,i)=>series.map(key=>at(i,key)));
  const max=Math.max(.01,...values),min=Math.min(-.01,...values);
  const x=(i:number)=>last?2+96*i/last:50;
  const y=(value:number)=>6+88*(max-value)/(max-min);
  const select=(n:number)=>setSelected(n>=last?null:Math.max(0,n));
  const inspect=(e:PointerEvent<HTMLDivElement>)=>{
    const rect=e.currentTarget.getBoundingClientRect();
    select(Math.round(((e.clientX-rect.left)/rect.width-.02)*last/.96));
  };
  return <>
    <div className={css.heading}>
      <h2>{title}</h2>
      <small>{current.day} · {status}</small>
    </div>
    <div className={css.legend} data-count={series.length}>
      {series.map(key=><div key={key}><Name account={key}/><strong>{pct(at(index,key),true)}</strong></div>)}
    </div>
    <div className={css.chart}>
      <div className={css.plot} role="slider" tabIndex={0} aria-label={label}
        aria-valuemin={0} aria-valuemax={last} aria-valuenow={index}
        aria-valuetext={[current.day,status,...series.map(key=>labels[key]+pct(at(index,key),true))].join('，')}
        onKeyDown={e=>{
          const i=({ArrowRight:index+1,ArrowUp:index+1,ArrowLeft:index-1,ArrowDown:index-1,Home:0,End:last} as Record<string,number>)[e.key];
          if(i!==undefined) { e.preventDefault();select(i); }
        }}
        onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);inspect(e);}}
        onPointerMove={e=>{if(e.pointerType==='mouse'||e.currentTarget.hasPointerCapture(e.pointerId)) inspect(e);}}>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {[max,0,min].map(n=><line key={n} x1="0" x2="100" y1={y(n)} y2={y(n)}
            stroke={n===0?'#ccd3dd':'var(--line)'} strokeDasharray={n===0?'4 4':undefined} vectorEffect="non-scaling-stroke"/>)}
          {series.map(key=><path key={key} className={css[key]} fill="none" stroke="currentColor"
            strokeWidth={key==='ai'?2.5:2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke"
            d={points.map((p,i)=>(!i||gap(p,key)||gap(points[i-1],key)?'M':'L')+x(i)+','+y(at(i,key))).join(' ')}/>)}
          <line x1={x(index)} x2={x(index)} y1="0" y2="100" stroke="#9aa7bb" strokeDasharray="3 3" vectorEffect="non-scaling-stroke"/>
        </svg>
        {series.map(key=><i key={key} className={css[key]} style={{left:x(index)+'%',top:y(at(index,key))+'%'}}/>)}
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

function Attribution({attribution:a,evaluation:v}: Performance) {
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
    {v && <>
      <p>实际改变成交 {v.affected} 笔 · 涉及 {v.matched} 天</p>
      <p className={css.meta}>已记录 {v.known} 次费用，共 ${v.cost.toFixed(4)}。{v.missing>0 && `另有 ${v.missing} 次复核缺少成本记录。`}</p>
      <p>扣除已知费用后的资产差　{v.known?signed.format(v.net):'暂无费用数据'}</p>
      <div className={css.stats}>{v.horizons.map(h=><span key={h.days}>后 {h.days} 日 · {h.samples} 天<b>{h.samples?signed.format(h.impact):'—'}</b></span>)}</div>
      <p className={css.meta}>仅对本会成交的撤单，假设持有到后续收盘，正数表示避免的损失。缺少连续收盘价或拆股记录时跳过。样本可能重叠，不能相加。</p>
    </>}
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

async function loadDay(day:string,snapshot=false) {
  const audit=await api<Audit>('performance?day='+encodeURIComponent(day)+(snapshot?'&origin=schwab':''));
  if(audit.detail?.day!==day || !Array.isArray(audit.bars)) throw Error('Missing trading day');
  return audit.detail;
}

const loadSnapshotDay=(day:string)=>loadDay(day,true);

function Day({detail:d}:{detail:PaperDetail}) {
  const [selected,setSelected]=useState<PaperAccount>('ai');
  const orders=d.orders.filter(o=>o.account===selected);
  const decision=d.decision;
  return <div className={css.day}>
    <p className={css.meta}>美东 {time(d.asOf)} · TQQQ {dollars.format(d.price)} · {dayStatus(d)}</p>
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
      <span>TQQQ <b>{d.shares[selected]} 股</b></span>
    </div>
    {!!d.satellite?.positions.length && <p className={css.meta}>其他持仓 {dollars.format(d.satellite.value)} · {d.satellite.positions.map(p=>p.symbol+' × '+p.shares).join('，')}</p>}
    {orders.length?<ul aria-label={labels[selected]+'委托'}>{orders.map((order,i)=><Fill key={i} order={order}/>)}</ul>
      :<p className={css.meta}>当日无委托</p>}
  </div>;
}

function Archive<T>({day,load,children}:{day:string;load:(day:string)=>Promise<T>;children:(detail:T)=>ReactNode}) {
  const [detail,setDetail]=useState<T|null>(null);
  const [failed,setFailed]=useState(false);
  const [retry,setRetry]=useState(0);
  useEffect(()=>{
    let stop=false;
    setFailed(false);
    // Don't fetch for a mount that React immediately discards.
    queueMicrotask(()=>{
      if(stop)return;
      void load(day).then(data=>{if(!stop)setDetail(data);}).catch(()=>{if(!stop)setFailed(true);});
    });
    return ()=>{stop=true;};
  },[day,retry,load]);
  if(detail) return children(detail);
  return failed?<div className={css.heading}><p role="alert">暂时无法读取记录。</p>
    <button type="button" className="text-button" onClick={()=>setRetry(n=>n+1)}>重试</button>
  </div>:<p role="status">正在读取记录…</p>;
}

function DailyLog({details,points,origin}:Performance) {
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
    {archive?<Archive key={archive} day={archive} load={origin?loadSnapshotDay:loadDay}>
      {detail=><Day detail={detail}/>}
    </Archive>:details.map(d=><details key={d.day} className={css.entry} open={day===d.day}>
      <summary onClick={e=>{e.preventDefault();setDay(day===d.day?'':d.day);}}>
        <span>{d.day}</span>
        <span>{d.incomplete?'数据不全':d.decision?decisions[d.decision.verdict]:d.closed?'未复核':'待复核'}</span>
        <span>{d.orders.filter(o=>o.fill).length} 笔成交</span>
      </summary>
      {day===d.day && <Day detail={d}/>}
    </details>)}
  </section>;
}

function Assumptions({initial,version,origin}:Performance) {
  return <details className={'card '+css.method}>
    <summary>模拟规则</summary>
    <p>三组各从 {dollars.format(initial)} 起步。每日按持仓市值占净值的比例计算资金利用率，再取均值。</p>
    <p>{origin?'长持组保留起始仓位和现金。两组量化按导入的 TQQQ 持仓批次和现金滚动交易，其他股票按市价计入净值。':'长持组首次尽量买入整股。两组量化各留一成建底仓，余款按五档策略滚动。'}</p>
    <p>AI 组复用实际账户的定时复核。仅在 AI 主动建议暂缓新增时撤销未成交的低接单。未取得有效判断时沿用量化规则。</p>
    <p>挂单和撤单从下一个完整分钟生效。触价按整单成交估算，单边费用 0.1%。不含分红、税费和 AI 调用费。</p>
    <small>{version}</small>
  </details>;
}

const instruments={option:'QQQ 临期期权',future:'MNQ 微型纳指期货'};
const priceText=(key:DerivativeKey,price:number)=>key==='option'?dollars.format(price):price.toFixed(2)+' 点';
const positionLabel=(key:DerivativeKey,direction:'long'|'short')=>key==='option'
  ?(direction==='long'?'看涨期权 1 张':'看跌期权 1 张')
  :(direction==='long'?'多头 1 手':'空头 1 手');

function DerivativeAccounts({metrics,points,details,initial}:DerivativePerformance) {
  const today=details[0];
  return <section className="card" aria-label="衍生品账户">
    <div className={css.heading}>
      <h2>衍生品账户</h2>
      <small>{points.length?'自 '+points[0].day+' 起':'等待首次采样'}</small>
    </div>
    <div className={css.compare}>
      {derivativeKeys.map(key=>{
        const m=metrics[key], a=today?.[key], pos=a?.position;
        return <div key={key}>
          <div className={css.row}>
            <span className={css.name}><i className={css[key]}/>{instruments[key]}</span>
            <small>{pos?positionLabel(key,pos.direction):'空仓'}</small>
          </div>
          <div className={css.amount}>
            <strong>{dollars.format(points.length?m.equity:initial)}</strong>
            {points.length>0 && <b className={tone(m.returnPct)}>{pct(m.returnPct,true)}</b>}
          </div>
          {points.length>0 && <div className={css.stats}>
            <span>最大回撤 <b>{pct(m.drawdownPct)}</b></span>
            <span>累计盈亏 <b>{signed.format(m.equity-initial)}</b></span>
            <span>成交 <b>{m.trades} 笔</b></span>
          </div>}
          {m.gaps>0 && <p className={css.warning}>{m.gaps} 个交易日数据不全 · 最近 {points.filter(p=>p.incomplete[key]).at(-1)?.day}</p>}
          {a?.note && a.note!=='持仓中' && <p className={a.incomplete?css.warning:css.meta}>{a.note}</p>}
        </div>;
      })}
    </div>
  </section>;
}

type DerivativeAudit={detail:DerivativeState;bars:DerivativeTick[]};
async function loadDerivativeDay(day:string,snapshot=false) {
  const audit=await api<DerivativeAudit>('performance?series=derivatives&day='+encodeURIComponent(day)+(snapshot?'&origin=schwab':''));
  if(audit.detail?.day!==day || !Array.isArray(audit.bars)) throw Error('Missing derivatives day');
  return audit.detail;
}

const loadSnapshotDerivativeDay=(day:string)=>loadDerivativeDay(day,true);
type Coverage=Awaited<ReturnType<typeof observationCoverage>>;
async function loadCoverage(day:string,snapshot=false){
  const report=await api<Coverage>('performance?series=derivatives&coverage=1&day='+encodeURIComponent(day)+(snapshot?'&origin=schwab':''));
  if(report.day!==day || !Array.isArray(report.missingQuotes))throw Error('Missing observation');
  return report;
}
const snapshotCoverage=(day:string)=>loadCoverage(day,true);
function CoverageCheck({day}:{day:string}){
  const snapshot=useContext(Snapshot);
  const [show,setShow]=useState(false);
  return <details onToggle={e=>{if(e.currentTarget.open)setShow(true);}}>
    <summary>核对缺失行情</summary>
    {show&&<Archive day={day} load={snapshot?snapshotCoverage:loadCoverage}>
      {({missingQuotes,reference})=><>
        {reference&&<p className={css.meta}>美东 {reference.slot} · {reference.price===null?'未查到对应的嘉信分钟收盘价。':
          '嘉信历史回查，QQQ 前一分钟收盘价 '+dollars.format(reference.price)+'。'}</p>}
        {derivativeKeys.map(key=>{
          const slots=missingQuotes.filter(v=>v.kind===key).map(v=>v.slot);
          return slots.length?<p className={css.meta} key={key}>{instruments[key]} · 持仓期间缺报价 {slots.length} 次，首个时点为美东 {slots[0]}。</p>:null;
        })}
        {!reference&&!missingQuotes.length&&<p className={css.meta}>原记录不足以确定缺失时点。</p>}
        <p className={css.meta}>历史回查仅供核对，无法还原当时的盘口。原信号、模拟成交和收益均保留。</p>
      </>}
    </Archive>}
  </details>;
}

function DerivativeDay({detail:d,historical}:{detail:DerivativeState;historical:boolean}) {
  return <>
    <p className={css.meta}>美东 {time(d.asOf)} · {d.closed?'已收盘':'盘中'}</p>
    <div className={css.signal}>
      <span>QQQ 早盘 {d.changePct===null?'—':pct(d.changePct,true)}</span>
      <strong>{d.waitingForOpen?'等待下一交易日':d.direction==='long'?'看多':d.direction==='short'?'看空':d.changePct!==null?'未达阈值':d.slot==='09:32'?'等待信号':'信号缺失'}</strong>
    </div>
    {d.closed&&!d.waitingForOpen&&(d.option.incomplete||d.future.incomplete)&&<CoverageCheck day={d.day}/>}
    {derivativeKeys.map(key=>{
      const a=d[key], p=a.position, q=p?.quote;
      return <div className={css.contract} key={key}>
        <div className={css.heading}>
          <Name account={key}/><small>{p?positionLabel(key,p.direction):'空仓'}</small>
        </div>
        <div className={css.stats}>
          <span>净值 <b>{dollars.format(a.equity)}</b></span>
          <span>现金 <b>{dollars.format(a.cash)}</b></span>
          <span>成交 <b>{a.fills.length} 笔</b></span>
        </div>
        {p && q && <p className={css.meta}>
          {q.symbol} · {q.expiry} 到期<br/>
          {q.kind==='option' && <>行权价 {dollars.format(q.strike)} · </>}开仓 {priceText(key,p.entry)}
        </p>}
        {a.incomplete && <p className={css.warning}>当日数据不全</p>}
        {d.paired?.[key] && <p className={css.meta}>同日反向试算 {signed.format(d.paired[key].reversal)}</p>}
        {historical && !a.fills.length && a.note && <p className={css.meta}>{a.note}</p>}
        {a.fills.length>0 && <ul aria-label={instruments[key]+'成交'}>
          {a.fills.map((f,i)=><li key={i}>
            <div className={css.heading}>
              <span>{time(f.at)} {f.action==='open'?'开仓':'平仓'} · {positionLabel(key,f.direction)}</span>
              <strong>{priceText(key,f.price)}</strong>
            </div>
            <p className={css.meta}>{f.symbol} · {f.reason}</p>
            <div className={css.heading}>
              <small>报价 {time(f.quoteAt)} · 费用 {dollars.format(f.fee)}</small>
              {f.pnl!==null && <strong className={tone(f.pnl)}>净盈亏 {signed.format(f.pnl)}</strong>}
            </div>
          </li>)}
        </ul>}
      </div>;
    })}
  </>;
}

function DerivativeLog({points,details}:DerivativePerformance) {
  const snapshot=useContext(Snapshot);
  const [selected,setSelected]=useState('');
  const day=selected||points.at(-1)!.day;
  const detail=details.find(d=>d.day===day);
  return <section className="card" aria-label="衍生品每日记录">
    <div className={css.heading}><h2>信号与成交</h2><small>美东时间</small></div>
    <select aria-label="选择衍生品交易日" className={css.archive} value={selected} onChange={e=>setSelected(e.target.value)}>
      {points.slice().reverse().map((p,i)=><option key={p.day} value={i?p.day:''}>
        {p.day} · {p.trades.option+p.trades.future} 笔成交{p.incomplete.option||p.incomplete.future?' · 数据不全':''}
      </option>)}
    </select>
    {detail?<DerivativeDay key={day} detail={detail} historical={!!selected}/>:<Archive key={day} day={day} load={snapshot?loadSnapshotDerivativeDay:loadDerivativeDay}>
      {record=><DerivativeDay detail={record} historical={!!selected}/>}
    </Archive>}
  </section>;
}

function Derivatives({data}:{data:DerivativePerformance}) {
  const comparisons=derivativeKeys.map(key=>{
    const pairs=data.points.filter(p=>p.closed && !p.incomplete[key]).flatMap(p=>p.paired?.[key]??[]);
    return {key,count:pairs.length,trend:pairs.reduce((n,p)=>n+p.trend,0),reversal:pairs.reduce((n,p)=>n+p.reversal,0)};
  });
  return <div className={css.layout}>
    <div>
      {data.points.length>0 && <section className="card">
        <ReturnChart series={derivativeKeys} points={data.points} initial={data.initial} label="期权与期货累计收益率"/>
      </section>}
      <DerivativeAccounts {...data}/>
      {comparisons.some(c=>c.count>0) && <section className="card">
        <h2>同日方向对照</h2>
        {comparisons.filter(c=>c.count>0).map(c=><div className={css.contract} key={c.key}>
          <div className={css.heading}><Name account={c.key}/><small>{c.count} 个交易日</small></div>
          <div className={css.amount}>
            <span>顺势 <b className={tone(c.trend)}>{signed.format(c.trend)}</b></span>
            <span>反向 <b className={tone(c.reversal)}>{signed.format(c.reversal)}</b></span>
          </div>
        </div>)}
        <p className={css.meta}>仅合计同一天两个方向都完整开平仓的净盈亏。反向试算不计入账户净值。</p>
      </section>}
    </div>
    <div>
      {!!data.points.length && <DerivativeLog {...data}/>}
      <details className={'card '+css.method}>
        <summary>模拟规则</summary>
        <p>两组各从 {dollars.format(data.initial)} 起步。按美东时间采样，报价可能延迟。</p>
        <p>QQQ 在 09:32 至 10:00 涨跌达到 0.35% 时顺势交易。10:30 进场，持仓期间每分钟检查止盈止损，12:00 起尝试平仓。</p>
        <p>期权组买入 1 张下一交易日到期的 QQQ 看涨或看跌期权，行权价取最接近 10:00 信号价的整数。含费不超过 $800，亏损 30% 或盈利 50% 退出。</p>
        <p>期权每张 100 股，单边费用 $0.65。嘉信盘口按卖一买入、买一卖出，价差超过中间价 10% 时不开仓。</p>
        <p>期货组做多或做空 1 手 MNQ，每点 $2，模拟开仓门槛 $5,000。亏损 100 点或盈利 150 点退出，单边费用 $1.50，按嘉信买一卖一模拟成交。</p>
        <p>同日反向试算用相同资金和时点，期权换成同一行权价的另一方向，期货交换多空。</p>
      </details>
    </div>
  </div>;
}

function CommonReturns({base,other}:{base:Performance;other:DerivativePerformance}) {
  const byDay=new Map(other.points.map(p=>[p.day,p]));
  const points:ChartPoint<PaperAccount|DerivativeKey>[]=[];
  for(const p of base.points) {
    const d=byDay.get(p.day);
    if(!p.closed || p.incomplete || !d?.closed || d.incomplete.option || d.incomplete.future) continue;
    const equity={...p.equity,...d.equity};
    if(!points.length && allAccounts.some(k=>!(equity[k]>0))) continue;
    points.push({day:p.day,closed:true,incomplete:false,equity});
  }
  return <div className={css.common}>
    {points.length<2?<section className={'card '+css.empty}>
      <Icon name="chart" size={32}/>
      <h2>等待共同收盘数据</h2>
      <p>原有三组 TQQQ 和两组衍生品都有两个完整收盘日后显示对比。</p>
    </section>:<section className="card">
      <ReturnChart series={allAccounts} points={points} initial={points[0].equity} title="同期收益率" label="五组同期收益率"/>
      <p className={css.meta}>以 {points[0].day} 各组收盘净值为起点，比较原有三组 TQQQ 和两组衍生品数据完整的收盘日。实验室单独统计。</p>
    </section>}
  </div>;
}

function ShortStrategies({data,initial}:{data:Performance['short'];initial:number}) {
  if(!data) return <p role="alert">短线账户读取失败，请刷新重试。</p>;
  const {points,details}=data;
  const latest=details[0];
  return <section className={css.lab} aria-label="短线模拟">
    <div className={css.period}>各组起点 {dollars.format(initial)} · 美东时间 · 不发出券商订单</div>
    <div className={css.layout}>
      {legs.map(k=>{
        const account=latest?.[k];
        let peak=initial,drawdown=0;
        for(const p of points){
          peak=Math.max(peak,p.equity[k]);
          drawdown=Math.min(drawdown,100*(p.equity[k]/peak-1));
        }
        const closes=details.flatMap(d=>d[k].fills.filter(f=>f.side==='sell'));
        const gaps=points.filter(p=>p.gaps[k] || !p.closed && p!==points.at(-1));
        const latestGap=gaps.at(-1);
        const gapNote=details.find(d=>d.day===latestGap?.day)?.[k];
        return <div key={k}><section className="card">
          <div className={css.heading}><h2>{k==='stock'?'强势股接力':'指数期权动量'}</h2>
            <span className={css.badge}>{account?.holding?'持仓中':account?'空仓':'待启动'}</span></div>
          {account && <>
            <div className={css.gain}><strong className={tone(account.equity-initial)}>{pct(rates(account.equity,initial),true)}</strong>
              <small>{dollars.format(account.equity)}</small></div>
            <div className={css.stats}><span>最大回撤<b>{pct(drawdown)}</b></span><span>近期平仓<b>{closes.length} 次</b></span>
              <span>盈利次数<b>{closes.filter(f=>(f.pnl??0)>0).length}</b></span></div>
            <p className={css.meta}>{latest.day} {latest.slot} · {account.note}</p>
            {account.holding && <p>{account.holding.signal.symbol} × {account.holding.units} · 成本 {dollars.format(account.holding.cost)}</p>}
          </>}
          {latestGap && <p className="notice">{gaps.length} 日行情或采样不全。最近 {latestGap.day}
            {gapNote?.gap&&gapNote.note?' · '+gapNote.note:' · 估值可能滞后。'}</p>}
          <p className={css.rule}>{k==='stock'?
            '从 NVDA、AMD、TSLA、META、AAPL、MSFT、AMZN、AVGO 选涨幅第一名。要求涨幅 ≥ 1.5%，领先 QQQ 至少 1 个百分点且 QQQ 不跌。使用 80% 现金，止损 2%，止盈 4%，单边费用 0.1%。':
            'QQQ 与 SPY 同向时选绝对涨幅或跌幅更大的一个，至少 0.45%。涨买看涨，跌买看跌。次交易日到期，最近整数行权价，1 张，含费限现金 8%。止损 30%，止盈 50%，单边 $0.65。'}</p>
        </section></div>;
      })}
    </div>
    <section className="card">
      {points.length?<ReturnChart series={legs} points={points.map(p=>({...p,incomplete:p.gaps}))} initial={initial} label="短线累计收益率"/>:
        <p className={css.meta}>等待首轮巡检。09:32 记录起点，10:00 排名，10:30 确认后才会模拟入场。</p>}
      <p className={css.meta}>美东 09:32 至 10:00 计算动量，10:30 保留至少 75% 才入场。按卖一买、买一卖。平仓与盈利次数统计最近 30 个交易日。股票和期权的点差上限分别为 0.2%、8%。持仓期间每分钟检查，12:00 起尝试平仓。跳空和缺报可能导致超出止损或隔夜。</p>
    </section>
    {details.length>0 && <section className="card"><h2>最近 30 个交易日</h2>
      {details.map(d=><details className={css.entry} key={d.day}>
        <summary>{d.day} · {d.slot}　{d.stock.fills.length+d.option.fills.length} 笔成交</summary>
        {legs.map(k=><div key={k}><p>{labels[k]} · {d[k].note}</p>
          {d[k].signal && <p className={css.meta}>{d[k].signal.symbol} · 早盘 {pct(d[k].signal.move,true)}</p>}
          {d[k].fills.map(f=><p key={f.at} className={css.meta}>{time(new Date(f.at).toISOString())} {f.symbol} {f.side==='buy'?'买':'卖'} {f.units} × {dollars.format(f.price)} · 费用 {dollars.format(f.fee)} {f.pnl!=null?' · 净盈亏 '+signed.format(f.pnl):''}</p>)}
        </div>)}
      </details>)}
    </section>}
  </section>;
}

function StrategyLab({history,forward,setForward}:{
  history?:Performance['points'];forward:boolean;setForward:(value:boolean)=>void;
}) {
  const all=useMemo(()=>(history??[]).flatMap(p=>p.lab?.day===p.day?[p.lab]:[]),[history]);
  const common=useMemo(()=>commonLab(all),[all]);
  const [sinceLaunch,toggleLaunch]=useState(false);
  const synchronized=forward && !sinceLaunch?common:null;
  const start=all.findIndex(p=>p.equity.recovery!=null);
  const snapshot=useContext(Snapshot);
  const [manual,setManual]=useState<boolean|readonly string[]>(false);
  const [attempt,retry]=useState(0);
  const [length,range]=useState(126);
  const [preferred,select]=useState<LabKey>('trend');
  const [comparison,compare]=useState<LabKey>('passive');
  const [historySort,sortHistory]=useState<ReviewSort>('gain');
  const rival=comparison===preferred?(preferred==='passive'?'trend':'passive'):comparison;
  const available=synchronized?.active??labKeys.filter(k=>!forward || k!=='recovery' || start>=0);
  const choice=available.includes(preferred)?preferred:available[0];
  const [sort,sortBy]=useState<'gain'|'drawdown'|'trades'>('gain');
  // The identity also changes on A → B → A, so a late result cannot reappear.
  const request=useMemo(()=>({forward,length,manual,attempt}),[forward,length,manual,attempt]);
  const [windows]=useState(viewedWindows);
  const [response,setResponse]=useState<{request:typeof request;value:HistoryResult|string;mixed:number[];onDenied?:()=>void}>();
  const current=response?.request===request?response.value:undefined;
  const result=typeof current==='string'?undefined:current;
  const research=result?.kind==='research'?result:null;
  useEffect(()=>{
    if(request.forward){windows.clear();return;}
    const controller=new AbortController();
    const {signal}=controller;
    let generation=0;
    const update=(value:HistoryResult|string)=>{
      if(signal.aborted) return;
      const active=++generation;
      if(typeof value!=='string' && value.kind==='unauthorized') windows.clear();
      const mixed=typeof value!=='string' && value.kind==='research'?windows.record(value.snapshot):[];
      // Both versions share the same session. Stop the parent reader before
      // clearing both tables, including any pending visibility refresh.
      const onDenied=()=>{
        if(signal.aborted || active!==generation) return;
        controller.abort();
        windows.clear();
        setResponse({request,value:{kind:'unauthorized'},mixed:[]});
      };
      setResponse({request,value,mixed,onDenied});
    };
    watchHistory(request.length,request.manual,signal,reason=>update(sourceReasons[reason]),update);
    return ()=>controller.abort();
  },[request,windows]);
  const points=forward?synchronized?.series??(sinceLaunch?all:[]):[];
  const stats=synchronized?.stats??labStats(points);
  const selected=stats[choice];
  const series=forward && sinceLaunch && choice==='recovery' && start>0?points.slice(start):points;
  const last=series.at(-1);
  const initial=synchronized?.base[choice]??points[0]?.initial??seed;
  const baseline=synchronized?.base.passive??(forward && choice==='recovery' && start>0?all[start-1].equity.passive:initial);
  const benchmark=last?rates(last.equity.passive,baseline):0;
  const delta=selected.gain-benchmark;
  const ordered=available.slice().sort((a,b)=>sort==='trades'?stats[a].trades-stats[b].trades:stats[b][sort]-stats[a][sort]);
  const trades=points.slice(synchronized?1:0).filter(p=>p.delta[choice]).reverse();
  const gaps=points.filter(p=>p.incomplete).length;
  return <section aria-label="策略实验室" className={css.lab}>
    {snapshot?<p className={css.meta}>从嘉信持仓起点开始跟踪。历史回测可在 $10,000 模拟盘查看。</p>:<div className={css.mode}>
      <div role="group" aria-label="实验数据来源" className={css.picker}>
        <button aria-pressed={!forward} onClick={()=>{if(forward) setManual(false);setForward(false);}}>历史回测</button>
        <button aria-pressed={forward} onClick={()=>setForward(true)}>上线后跟踪</button>
      </div>
      {!forward && <select aria-label="回测窗口" value={length} onChange={e=>{setManual(false);range(Number(e.target.value));}}>
        {[21,63,126,252,504,756,1260].map(n=><option key={n} value={n}>近 {n} 日</option>)}
        <option value={-1}>全部可用日线</option>
      </select>}
    </div>}
    {!forward && (!result?<p role="status">{typeof current==='string'
      ?current+'正在读取嘉信日线…':'正在读取历史回测…'}</p>:<>
      <div className={css.source} aria-label="回测数据来源" role="group">
        {result.kind==='research'?<p role="status">
          <strong>Lab 研究快照</strong><span>{result.status==='stale'?'已过期':'已按拆股调整'}</span>
          <small>美东 {result.snapshot.asOfTradingDay} 收盘 · {result.snapshot.window} 日 · 模型 v{result.snapshot.modelVersion} · 修订 {result.snapshot.revision}</small>
          <small>生成于北京时间 {beijingTime(result.snapshot.computedAtUtc)}</small>
          {response?.mixed.length ? <small><strong>窗口批次不同</strong>　此前查看的 {response.mixed.join('、')} 日快照与本次数据或版本不同。</small>:null}
        </p>:result.kind==='unauthorized'?<p className="notice" role="alert">无法验证登录身份，请重新登录后再试。</p>:
        result.kind==='unavailable'?<p role="alert"><strong>Lab 研究快照</strong>
          <small>{sourceReasons[result.reason]}已隐藏上次结果。</small>
          <button type="button" className="text-button" onClick={()=>setManual(true)}>改用嘉信日线回测</button></p>:
        result.kind==='unaligned'?<p className="notice" role="alert">嘉信日线无法覆盖研究快照的全部日期及预热期。
          <button type="button" className="text-button" onClick={()=>setManual(true)}>改用最新日线区间</button></p>:
        <p role="status">
          <strong>{result.kind==='daily'?'嘉信日线 · 本机回测':'嘉信日线 · 暂无回测结果'}</strong>
          {result.kind==='daily'&&<small>美东 {result.points.at(-1)?.day} 收盘 · {result.points.length} 日 · 本机重算模拟成交</small>}
          <small>{result.reason==='empty'?'此窗口暂无 Lab 研究快照。':
            result.reason==='long'?'该窗口不支持 Lab 研究快照。':sourceReasons[result.reason]}</small>
        </p>}
        <button type="button" className="text-button" onClick={()=>{setManual(false);retry(n=>n+1);}}>
          <Icon name="refresh" size={15}/>{research?'刷新':result.kind==='unauthorized'?'重试':supportsResearch(length)?'重试研究快照':'重新获取'}
        </button>
      </div>
      {research?.status==='stale' && <p role="alert" className="notice">
        研究快照已过期，仅显示截至 {research.snapshot.asOfTradingDay} 的上次结果。
        <button type="button" className="text-button" onClick={()=>setManual(true)}>改用嘉信日线回测</button>
      </p>}
      {result.kind==='failed' && <p className="notice" role="alert">无法读取连续的嘉信日线，暂时无法回测。</p>}
      {result.kind==='short' && <p className="notice" role="alert">扣除 50 日预热后仅有 {result.available} 个交易日，请选择较短窗口或全部可用日线。</p>}
    </>)}
    {forward && all.length>0 && <div className={css.source} role="group" aria-label="跟踪数据来源">
      <p role="status"><strong>上线后模拟跟踪</strong><span>{snapshot?'嘉信持仓起点':'$10,000 起点'}</span>
        <small>最近记录 · 美东 {all.at(-1)?.day} · {dayStatus(all[all.length-1])}</small>
      </p>
    </div>}
    {forward && !snapshot && history && <Trials points={history}/>}
    {forward && all.length>0 && <div className={css.mode}>
      <div className={css.picker} role="group" aria-label="跟踪统计期间">
        <button type="button" aria-pressed={!sinceLaunch} onClick={()=>toggleLaunch(false)}>同期收盘</button>
        <button type="button" aria-pressed={sinceLaunch} onClick={()=>toggleLaunch(true)}>各自启动至今</button>
      </div>
      {!sinceLaunch && <small className={css.meta}>从各组共同的首个连续完整收盘点起算，起点成交不计入。{!all.at(-1)?.closed?'盘中数据未加入排名。':''}</small>}
    </div>}
    {forward && history && !last && all.length>0 && <p className={css.meta}>需要至少两个连续、完整的共同收盘点。可切换到各自启动至今查看较早或盘中记录。</p>}
    {forward && history && !last && !all.length && <section className={'card '+css.empty}>
      <Icon name="chart" size={32}/><h2>等待下一次盘中采样</h2>
      <p>跟踪从上线后首个有效交易时点开始。历史回测独立展示，不计入跟踪结果。</p>
      {!snapshot && <button className="text-button" onClick={()=>{setManual(false);setForward(false);}}>先看历史回测</button>}
    </section>}
    {!forward && result?.kind==='research' && <ResearchStudyV2 base={result.snapshot} onDenied={response?.onDenied}/>}
    {!forward && (result?.kind==='research' || result?.kind==='daily') &&
      <HistoryComparison data={result} left={preferred} right={rival}
        onPair={(a,b)=>{select(a);compare(b);}} sort={historySort} onSort={sortHistory}
        fallback={()=>setManual(result.points.map(p=>p.day))}
        chart={<ReturnChart<LabKey> key={preferred+rival+length} series={[preferred,rival]}
          points={result.points} initial={seed} label="实验策略收益走势" title="收益走势"/>}/>}
    {forward && last && <>
      <div className={css.period}>{series[0].day} 至 {last.day} · {series.length} 个交易日 · TQQQ</div>
      {synchronized && (synchronized.skipped>0||available.length<labKeys.length) && <p className={css.meta}>已排除较早的 {synchronized.skipped} 个收盘记录。当前 {available.length} 组策略可比。</p>}
      {sinceLaunch && start>0 && <p className={css.meta}>分段回补自 {all[start].day} 起独立跟踪，排名按各自起点计算。选中它时，图中长持收益从同日起算。</p>}
      {gaps>0 && <p role="alert" className="notice">{gaps} 天数据不完整，缺失的成交未补算。</p>}
      <div className={css.layout}>
        <div>
          <section className={'card '+css.focus}>
            <div className={css.heading}><select className={css.pickStrategy} aria-label="查看策略" value={choice} onChange={e=>select(e.target.value as LabKey)}>
                {available.map(k=><option key={k} value={k}>{labNames[k]}</option>)}
              </select><span className={css.badge}>跟踪收益</span></div>
            <div className={css.gain}><strong className={tone(selected.gain)}>{pct(selected.gain,true)}</strong>
              <small>{choice==='passive'?'基准收益':Math.abs(delta)<.005?'与长持持平':(delta>=0?'领先长持 ':'落后长持 ')+Math.abs(delta).toFixed(2)+' 个百分点'}</small></div>
            <div className={css.stats}><span>最大回撤<b>{pct(selected.drawdown)}</b></span>
              <span>平均仓位<b>{pct(selected.exposure)}</b></span><span>模拟成交<b>{selected.trades} 笔</b></span></div>
            <ReturnChart key={choice+length+String(sinceLaunch)} series={choice==='passive'?['passive']:[choice,'passive']}
              points={series} initial={{...last.equity,[choice]:initial,passive:baseline}} label="实验策略收益走势" title="收益走势"/>
            <p className={css.rule}><strong>调仓规则</strong>　{labRules[choice]}</p>
          </section>
          {synchronized&&!snapshot&&<LiveComparison common={synchronized} choice={choice}/>}
          <details className={'card '+css.method}>
            <summary>如何计算收益和回撤</summary>
            <p>{synchronized?'所选策略的起始收盘权益为':'各组独立起点为'} {dollars.format(initial)}，按整股交易，买卖各扣成交额的 0.1%。只在目标档位变化时调仓，不融资，不计分红、现金利息或税费。</p>
            <p>信号只用上一交易日及更早的收盘价。首次盘中信号确认后，按下一完整分钟的开盘价模拟成交。盘中结果可能变化。</p>
            <p>最大回撤按每日净值相对先前高点的最大跌幅计算。平均仓位按每日持仓市值占净值的比例计算。历史模拟不能预测未来表现。</p>
          </details>
        </div>
        <div>
          <section className="card">
            <div className={css.heading}><h2>策略对比</h2>
              <select aria-label="策略排序" value={sort} onChange={e=>sortBy(e.target.value as typeof sort)}>
                <option value="gain">收益从高到低</option><option value="drawdown">回撤从小到大</option><option value="trades">交易从少到多</option>
              </select>
            </div>
            <p className={css.meta}>点选策略可查看走势、调仓规则和最近成交。</p>
            <div className={css.ranks}>
              {ordered.map(k=><button key={k} aria-pressed={k===choice} onClick={()=>{
                select(k);
                const top=document.querySelector<HTMLElement>('[aria-label="策略实验室"]');
                if(top && top.getBoundingClientRect().width<880) top.scrollIntoView({block:'start'});
              }}>
                <span><Name account={k}/><small>{stats[k].trades} 笔 · 回撤 {pct(stats[k].drawdown)}</small></span>
                <span><b className={tone(stats[k].gain)}>{pct(stats[k].gain,true)}</b><small>{dollars.format(stats[k].equity)}</small></span>
              </button>)}
            </div>
          </section>
          <section className="card">
            <div className={css.heading}><h2>{labels[choice]} · 最近成交</h2><small>美东日期</small></div>
            {!trades.length && <p className={css.meta}>区间内没有新的模拟成交，保留原有持仓和现金。</p>}
            {trades.slice(0,5).map(p=><div className={css.trade} key={p.day}>
              <small>{p.day}</small><span>{p.delta[choice]>0?'买入':'卖出'} {Math.abs(p.delta[choice])} 股</span>
              <b>{dollars.format(p.fill!)}</b>
            </div>)}
          </section>
        </div>
      </div>
    </>}
  </section>;
}

type Group='tqqq'|'derivatives'|'common'|'lab'|'short'|'board';
type Pending={pending:true;minute?:MinuteStatus|null};

function OriginSummary({origin:o,group}:{origin:PaperOrigin;group:Group}){
  const holdings=[{symbol:'TQQQ',shares:o.shares,price:o.price},...o.other].filter(p=>p.shares>0);
  const cashOnly=group==='derivatives' || group==='short';
  return <section className={'card '+css.origin} aria-label="嘉信起点明细">
    <div className={css.heading}><h2>起始净值 {dollars.format(o.initial)}</h2>
      <small>{newYorkDay(Date.parse(o.at))} {time(o.at)} 美东</small></div>
    <div className={css.holdings}>
      <span>现金 <b>{dollars.format(o.cash)}</b></span>
      {holdings.map(p=><span key={p.symbol}>{p.symbol} <b>{p.shares} 股</b> × {dollars.format(p.price)}</span>)}
    </div>
    <p className={css.meta}>仅在起点导入一次，之后各组独立模拟，不跟随实盘变动。{group==='board'||group==='common'
      ?'各组使用同一组起始持仓与现金。':cashOnly
      ?'原持仓按市价计入净值，仅用现金开仓。资金不足时跳过交易。'
      :'TQQQ 策略使用原有持仓和现金，其他股票保留并按市价估值。'}</p>
  </section>;
}

export function StrategyPerformance({lab,...scope}:ReviewScope & {lab:boolean}) {
  const [snapshot,change]=useState(false);
  const [group,setGroup]=useState<Group>('tqqq');
  return <section aria-label="策略表现" className={css.panel}>
    <div className={css.origins} role="tablist" aria-label="模拟盘起点">
      <span aria-hidden="true">模拟盘</span>
      {['$10,000 起点','嘉信持仓起点'].map((name,i)=>{
        const selected=snapshot===!!i;
        return <button key={name} role="tab" id={'origin-'+i} aria-controls="simulation"
          aria-selected={selected} tabIndex={selected?0:-1} type="button" onClick={()=>change(!!i)}
          onKeyDown={e=>{
            if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return;
            e.preventDefault();
            const next=e.key==='Home'?0:e.key==='End'?1:1-i;
            change(!!next);
            document.getElementById('origin-'+next)?.focus();
          }}>{name}</button>;
      })}
    </div>
    <ReviewContext.Provider value={scope}><Snapshot.Provider value={snapshot}>
      <Simulation key={String(snapshot)} group={lab?'lab':group} setGroup={setGroup}/>
    </Snapshot.Provider></ReviewContext.Provider>
  </section>;
}

function Simulation({group,setGroup}:{group:Group;setGroup:(group:Group)=>void}) {
  const snapshot=useContext(Snapshot);
  const [forward,setForward]=useState(snapshot);
  const historical=group==='lab' && !snapshot && !forward;
  const [result,setData]=useState<Performance|Pending|null>(null);
  const pending=result && 'pending' in result;
  const data=pending?null:result;
  const [busy,setBusy]=useState(true);
  const [error,setError]=useState(false);
  const [refresh,setRefresh]=useState(0);
  useEffect(()=>{
    // Cash history has its own refresh and identity checks. Never show an old
    // simulation after switching back, or poll the account while viewing it.
    if(historical) {
      setData(null);setBusy(false);setError(false);
      return;
    }
    let stop=false;
    setBusy(true);setError(false);
    let reading=false;
    const read=async()=>{
      if(reading || stop) return;
      reading=true;
      try {
        const value=await api<Performance|Pending>(snapshot?'performance?origin=schwab':'performance');
        if(snapshot && !('pending' in value) && !value.origin) throw Error('Unknown simulation');
        if(!stop){setData(value);setError(false);}
      } catch (error) {
        if(!stop) {
          if(error instanceof ApiError && (error.status===401 || error.status===403)) setData(null);
          setError(true);
        }
      }
      finally {reading=false;if(!stop)setBusy(false);}
    };
    queueMicrotask(read);
    const timer=setInterval(()=>{
      if(!document.hidden && minuteSlot(Date.now()-60000)) void read();
    },60000);
    const show=()=>{if(!document.hidden) void read();};
    document.addEventListener('visibilitychange',show);
    return ()=>{stop=true;clearInterval(timer);document.removeEventListener('visibilitychange',show);};
  },[snapshot,refresh,historical]);
  const count=data?.points.length??0;
  const derivatives=data?.derivatives;
  return <div id="simulation" role="tabpanel" aria-labelledby={'origin-'+Number(snapshot)} aria-busy={!historical && busy}>
    {!historical && <>
    <div className={css.heading}>
      <span className={css.meta}>{snapshot?'嘉信行情 · 仅模拟':group==='short'?'嘉信实时盘口 · 仅模拟':group==='lab'?'嘉信日线与分钟线 · 仅模拟':'嘉信行情 · 早期模拟含 Yahoo 数据'}</span>
      <button type="button" className="text-button" onClick={()=>setRefresh(n=>n+1)} disabled={busy}>
        <Icon name="refresh" size={15}/>{error?'重试':'刷新'}
      </button>
    </div>
    {error && <p className="notice" role="alert">暂时无法更新策略表现。</p>}
    {!result && busy && <p role="status">正在读取模拟记录…</p>}
    {result && <CheckStatus minute={result.minute} data={data}/>}
    {pending && <section className={'card '+css.empty}>
      <h2>等待嘉信持仓快照</h2>
      <p>常规交易时段内，账户同步、流水对账和持仓报价齐全后自动建立。请确认嘉信授权仍有效。</p>
    </section>}
    {data?.origin && <OriginSummary origin={data.origin} group={group}/>}
    </>}
    {group!=='lab' && (data || !snapshot) && <div className={css.groups} role="group" aria-label="模拟账户分组">
      <button type="button" aria-pressed={group==='tqqq'} onClick={()=>setGroup('tqqq')}>TQQQ</button>
      <button type="button" aria-pressed={group==='derivatives'} onClick={()=>setGroup('derivatives')} aria-label="纳指期权与期货">期权期货</button>
      <button type="button" aria-pressed={group==='short'} onClick={()=>setGroup('short')}>短线</button>
      <button type="button" aria-pressed={group==='common'} onClick={()=>setGroup('common')}>同期对比</button>
      <button type="button" aria-pressed={group==='board'} onClick={()=>setGroup('board')}>排行榜</button>
    </div>}
    {data && group==='board' && <StrategyBoard data={data}/>}
    {data && group==='short' && <ShortStrategies data={data.short} initial={data.initial}/>}
    {(data || !snapshot) && group==='lab' && <StrategyLab history={data?.points} forward={forward} setForward={setForward}/>}
    {data && (group==='common'||group==='derivatives') && (!derivatives?<p role="alert" className="notice">暂时无法读取期权和期货账户，请刷新重试。</p>:
      group==='derivatives'?<Derivatives data={derivatives}/>:<CommonReturns base={data} other={derivatives}/>)}
    {data && group==='tqqq' && (count===0?<section className={'card '+css.empty}>
      <Icon name="chart" size={32}/>
      <h2>等待首个交易日</h2>
      <p>长持、纯量化、量化 + AI 三组各以 {dollars.format(data.initial)} 起步，首笔行情到达后显示表现。</p>
      <Assumptions {...data}/>
    </section>:<>
      {data.gaps>0 && <p className="notice">有 {data.gaps} 个交易日行情不完整，模拟成交和收益可能有偏差。</p>}
      <div className={css.layout}>
        <div>
          <section className="card"><ReturnChart series={accounts} points={data.points} initial={data.initial} label="三组累计收益率"/></section>
          <Compare {...data}/>
        </div>
        <div>
          <Attribution {...data}/>
          <ReviewImpact data={data}/>
          <Assumptions {...data}/>
          {!!data.details.length && <DailyLog {...data}/>}
        </div>
      </div>
    </>)}
  </div>;
}
