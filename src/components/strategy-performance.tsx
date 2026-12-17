'use client';

import { useEffect, useState, type PointerEvent, type ReactNode } from 'react';
import { accounts, type PaperAccount, type PaperDetail, type PaperOrder, type Performance } from '../ai/performance-types';
import { derivativeKeys, type DerivativeKey, type DerivativePerformance, type DerivativeState, type DerivativeTick } from '../ai/derivative-types';
import { api } from '../lib/client-api';
import { Icon } from './ui';
import css from './strategy-performance.module.css';

const labels={hold:'长持',rules:'纯量化',ai:'量化 + AI',option:'临期期权',future:'微型期货'};
const allAccounts=[...accounts,...derivativeKeys];
type Account=PaperAccount|DerivativeKey;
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

function AuditDownload({name,load}:{name:string; load:()=>unknown}) {
  const [state,setState]=useState<'ready'|'busy'|'failed'>('ready');
  const download=async()=>{
    setState('busy');
    try {
      const data=await load();
      const href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
      const a=document.createElement('a');
      a.href=href;
      a.download=name;
      a.click();
      setTimeout(()=>URL.revokeObjectURL(href),1000);
      setState('ready');
    } catch { setState('failed'); }
  };
  return <button type="button" className="text-button" disabled={state==='busy'} onClick={download}>
    <Icon name="download" size={15}/>{state==='busy'?'准备中…':state==='failed'?'重新下载':'审计 JSON'}
  </button>;
}

function Day({detail:d,audit}:{detail:PaperDetail;audit?:Audit}) {
  const [selected,setSelected]=useState<PaperAccount>('ai');
  const orders=d.orders.filter(o=>o.account===selected);
  const decision=d.decision;
  return <div className={css.day}>
    <div className={css.heading}>
      <p className={css.meta}>美东 {time(d.asOf)} · TQQQ {dollars.format(d.price)} · {dayStatus(d)}</p>
      <AuditDownload name={'ETHAN_TQQQ_'+d.day+'.json'} load={()=>audit??loadDay(d.day)}/>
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

function Archive<T>({day,load,children}:{day:string;load:(day:string)=>Promise<T>;children:(audit:T)=>ReactNode}) {
  const [audit,setAudit]=useState<T|null>(null);
  const [failed,setFailed]=useState(false);
  const [retry,setRetry]=useState(0);
  useEffect(()=>{
    let stop=false;
    setFailed(false);
    void load(day).then(data=>{if(!stop)setAudit(data);}).catch(()=>{if(!stop)setFailed(true);});
    return ()=>{stop=true;};
  },[day,retry,load]);
  if(audit) return children(audit);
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
    {archive?<Archive key={archive} day={archive} load={loadDay}>
      {audit=><Day detail={audit.detail} audit={audit}/>}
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
          {m.gaps>0 && <p className={css.warning}>{m.gaps} 个交易日数据不全</p>}
          {a?.note && a.note!=='持仓中' && <p className={a.incomplete?css.warning:css.meta}>{a.note}</p>}
        </div>;
      })}
    </div>
  </section>;
}

type DerivativeAudit={detail:DerivativeState;bars:DerivativeTick[]};
async function loadDerivativeDay(day:string) {
  const audit=await api<DerivativeAudit>('performance?series=derivatives&day='+encodeURIComponent(day));
  if(audit.detail?.day!==day || !Array.isArray(audit.bars)) throw Error('Missing derivatives day');
  return audit;
}

function DerivativeDay({detail:d,audit,historical}:{detail:DerivativeState;audit?:DerivativeAudit;historical:boolean}) {
  return <>
    <div className={css.heading}>
      <small>美东 {time(d.asOf)} · {d.closed?'已收盘':'盘中'}</small>
      <AuditDownload name={'ETHAN_DERIVATIVES_'+d.day+'.json'} load={()=>audit??loadDerivativeDay(d.day)}/>
    </div>
    <div className={css.signal}>
      <span>QQQ 早盘 {d.changePct===null?'—':pct(d.changePct,true)}</span>
      <strong>{d.direction==='long'?'看多':d.direction==='short'?'看空':d.changePct!==null?'未达阈值':d.slot==='09:32'?'等待信号':'信号缺失'}</strong>
    </div>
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
    {detail?<DerivativeDay key={day} detail={detail} historical={!!selected}/>:<Archive key={day} day={day} load={loadDerivativeDay}>
      {audit=><DerivativeDay detail={audit.detail} audit={audit} historical={!!selected}/>}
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
        <p>QQQ 在 09:32 至 10:00 涨跌达到 0.35% 时顺势交易。10:30 进场，11:00 和 11:30 检查止盈止损，12:00 平仓。</p>
        <p>期权组买入 1 张下一交易日到期的 QQQ 看涨或看跌期权，行权价取最接近 10:00 信号价的整数。含费不超过 $800，亏损 30% 或盈利 50% 退出。</p>
        <p>期权每张 100 股，单边费用 $0.65。按 Yahoo 最新成交价模拟，单边滑点取 $0.05 和成交价 1% 较高者，向上取整到美分。</p>
        <p>期货组做多或做空 1 手 MNQ，每点 $2，模拟开仓门槛 $5,000。亏损 100 点或盈利 150 点退出，单边费用 $1.50，另计 0.25 点滑点。</p>
        <p>同日反向试算用相同资金和时点，期权换成同一行权价的另一方向，期货交换多空。</p>
      </details>
    </div>
  </div>;
}

function CommonReturns({base,other}:{base:Performance;other:DerivativePerformance}) {
  const byDay=new Map(other.points.map(p=>[p.day,p]));
  const points:ChartPoint<Account>[]=[];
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
      <p>五组账户都有两个完整收盘日后显示同期收益。</p>
    </section>:<section className="card">
      <ReturnChart series={allAccounts} points={points} initial={points[0].equity} title="同期收益率" label="五组同期收益率"/>
      <p className={css.meta}>以 {points[0].day} 各组收盘净值为起点，仅比较五组数据完整的收盘日。</p>
    </section>}
  </div>;
}

export function StrategyPerformance() {
  const [data,setData]=useState<Performance|null>(null);
  const [group,setGroup]=useState<'tqqq'|'derivatives'|'common'>('tqqq');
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
  const derivatives=data?.derivatives;
  return <section aria-label="策略表现" aria-busy={busy} className={css.panel}>
    <div className={css.heading}>
      <div><h2>策略表现</h2><span className={css.badge}>模拟账户</span></div>
      <button type="button" className="text-button" onClick={()=>setRefresh(n=>n+1)} disabled={busy}>
        <Icon name="refresh" size={15}/>{error?'重试':'刷新'}
      </button>
    </div>
    <p className={css.meta}>独立模拟实验使用嘉信行情和 Yahoo Finance 分钟线、衍生品报价。模拟交易和盈亏不计入嘉信账户。</p>
    {error && <p className="notice" role="alert">暂时无法更新策略表现。</p>}
    {!data && busy && <p role="status">正在读取模拟记录…</p>}
    {data && <div className={css.groups} role="group" aria-label="模拟账户分组">
      <button type="button" aria-pressed={group==='tqqq'} onClick={()=>setGroup('tqqq')}>TQQQ</button>
      <button type="button" aria-pressed={group==='derivatives'} onClick={()=>setGroup('derivatives')}>纳指期权与期货</button>
      <button type="button" aria-pressed={group==='common'} onClick={()=>setGroup('common')}>同期对比</button>
    </div>}
    {data && group!=='tqqq' && (!derivatives?<p role="alert" className="notice">暂时无法读取期权和期货账户，请刷新重试。</p>:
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
          <Assumptions {...data}/>
          {!!data.details.length && <DailyLog {...data}/>}
        </div>
      </div>
    </>)}
  </section>;
}
