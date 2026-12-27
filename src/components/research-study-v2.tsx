'use client';

import {useEffect,useId,useMemo,useState} from 'react';
import {labNames} from '../ai/strategy-lab';
import {beijingTime} from '../lib/format';
import type {ResearchSnapshot} from '../research-contract';
import {assertFields,parseResearchSnapshotV2,V2_AMOUNTS,V2_MAX_BYTES,V2_WINDOWS,
  type ResearchSnapshotV2} from '../research-contract-v2';
import {Icon} from './ui';
import css from './research-study-v2.module.css';

type Capital=ResearchSnapshotV2['initialCash'];
type WindowDays=ResearchSnapshotV2['window'];
type ReadResult={status:'ready'|'stale';snapshot:ResearchSnapshotV2} |
  {status:'empty'|'denied'|'unavailable'|'invalid'};
const names={...labNames,momentum:'绝对动量',meanReversion:'均线偏离回归'};
const dollars=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const pct=(v:number)=>(v>=.005?'+':'')+Number(v.toFixed(2)).toFixed(2)+'%';
const issues={
  empty:'这个本金和窗口还没有发布 v2 快照。',
  denied:'无法验证登录身份，请重新登录后再试。',
  unavailable:'暂时无法读取 v2 快照，请稍后重试。',
  invalid:'快照未通过校验，已停止显示。',
};

// There is no daily-bar, v1 or other window fallback. Only one slot is read.
export async function readStudyV2(capital:Capital,days:WindowDays,signal:AbortSignal,onDenied?:()=>void):Promise<ReadResult>{
  signal.throwIfAborted();
  if(!V2_AMOUNTS.includes(capital)||!V2_WINDOWS.includes(days))return {status:'invalid'};
  let failure:'unavailable'|'invalid'='unavailable';
  try{
    const response=await fetch('/api/research/v2/latest?symbol=TQQQ&capital='+capital+'&window='+days,{
      method:'GET',mode:'same-origin',credentials:'same-origin',cache:'no-store',redirect:'manual',
      signal:AbortSignal.any([signal,AbortSignal.timeout(15000)]),
    });
    signal.throwIfAborted();
    if(response.status===401 || response.status===403 || response.type==='opaqueredirect' ||
      response.redirected || (response.status>=300 && response.status<400)){
      onDenied?.();
      return {status:'denied'};
    }
    if(response.status!==200)return {status:'unavailable'};
    failure='invalid';
    const limit=V2_MAX_BYTES+128;
    if(response.headers.get('content-type')?.split(';')[0].trim()!=='application/json' ||
      Number(response.headers.get('content-length'))>limit || !response.body)return {status:'invalid'};
    const reader=response.body.getReader(),bytes=new Uint8Array(limit);
    let length=0;
    for(;;){
      const part=await reader.read();
      signal.throwIfAborted();
      if(part.done)break;
      if(length+part.value.length>limit){
        void reader.cancel().catch(()=>{});
        return {status:'invalid'};
      }
      bytes.set(part.value,length);
      length+=part.value.length;
    }
    const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,length));
    const body=JSON.parse(text);
    assertFields(body,'status snapshot');
    if(body.status==='empty' && body.snapshot===null)return {status:'empty'};
    if(body.status!=='ready' && body.status!=='stale')return {status:'invalid'};
    const snapshot=parseResearchSnapshotV2(body.snapshot);
    if(snapshot.symbol!=='TQQQ' || snapshot.initialCash!==capital || snapshot.window!==days)return {status:'invalid'};
    return {status:body.status,snapshot};
  }catch{
    signal.throwIfAborted();
    return {status:failure};
  }
}

export function studySync(base:ResearchSnapshot,study:ResearchSnapshotV2){
  if(base.asOfTradingDay!==study.asOfTradingDay)return '截止日与原表不同';
  if(base.inputHash!==study.inputHash || base.revision!==study.revision)return '数据批次与原表不同';
  return '与原表同批';
}

function StudyTable({base,study,stale}:{base:ResearchSnapshot;study:ResearchSnapshotV2;stale:boolean}){
  const sync=studySync(base,study);
  const aligned=study.window===base.window && study.initialCash===10000;
  const balances=study.series.flatMap(line=>line.values.map(p=>p[1]));
  const high=Math.max(study.initialCash,...balances),low=Math.min(study.initialCash,...balances);
  const y=(v:number)=>high===low?10:1+18*(high-v)/(high-low);
  return <>
    <div className={css.asOf} role="status">
      <strong>{study.startDay} 至 {study.asOfTradingDay} · 美东收盘</strong>
      <span className={stale||sync!=='与原表同批'?css.warning:css.synced}>
        {stale?'已过期 · ':''}{sync}
      </span>
      <small>北京时间 {beijingTime(study.computedAtUtc)} 生成 · 模型 v{study.modelVersion} · 修订 {study.revision}</small>
      {!aligned&&<small>原表以 $10,000 回测 {base.window} 日。当前本金或窗口不同。</small>}
    </div>
    <table className={css.results} aria-label="八种日线策略表现">
      <colgroup><col/><col/><col/><col/></colgroup>
      <thead><tr>
        <th scope="col">策略<small>权益走势</small></th>
        <th scope="col">收益率<small>期末权益</small></th>
        <th scope="col">最大回撤<small>年化夏普</small></th>
        <th scope="col">交易成本<small>模拟成交</small></th>
      </tr></thead>
      <tbody>{study.series.map(line=><tr key={line.id}>
        <th scope="row">{names[line.id]}
          <svg viewBox="0 0 88 20" aria-hidden="true" focusable="false">
            <path d={'M0 '+y(study.initialCash)+'H88'} stroke="var(--line)" strokeDasharray="3 2"/>
            <polyline points={'0,'+y(study.initialCash)+' '+line.values.map(([,v],i)=>
              (88*(i+1)/study.window).toFixed(2)+','+y(v).toFixed(2)).join(' ')}
              stroke="currentColor" strokeWidth="1.5" fill="none"/>
          </svg>
        </th>
        <td><b className={line.returnPct>0?'positive':line.returnPct<0?'negative':''}>{pct(line.returnPct)}</b>
          <small>{dollars.format(line.equity)}</small></td>
        <td>{pct(line.drawdownPct)}<small>{line.sharpe===null?'—':line.sharpe.toFixed(2)}</small></td>
        <td>{dollars.format(line.costs)}<small>{line.trades} 笔</small></td>
      </tr>)}</tbody>
    </table>
    <p className={css.note}>八条曲线共用刻度，虚线为起始本金。夏普按无风险利率 0% 计算，波动接近零时显示“—”。</p>
  </>;
}

type StudyProps={base:ResearchSnapshot;onDenied?:()=>void};
function OpenStudy({base,onDenied}:StudyProps){
  const [capital,setCapital]=useState<Capital>(10000);
  const [days,setDays]=useState<WindowDays>(base.window);
  const [attempt,retry]=useState(0);
  // A new v1 read on return to the page also rechecks the expanded v2 slot.
  const request=useMemo(()=>({base,capital,days,attempt}),[base,capital,days,attempt]);
  const [reply,setReply]=useState<{request:typeof request;result:ReadResult}>();
  const current=reply?.request===request?reply.result:null;
  useEffect(()=>{
    const controller=new AbortController();
    const {signal}=controller;
    queueMicrotask(async()=>{
      if(signal.aborted)return;
      try{
        const result=await readStudyV2(request.capital,request.days,signal,onDenied);
        if(!signal.aborted)setReply({request,result});
      }catch{
        if(!signal.aborted)setReply({request,result:{status:'unavailable'}});
      }
    });
    return ()=>controller.abort();
  },[request,onDenied]);
  return <div className={css.body}>
    <p className={css.note}>原表固定 $10,000、六种策略。v2 增加绝对动量和均线偏离回归。整股交易会留下现金，小本金的收益率可能不同。</p>
    <div className={css.controls}>
      <label>研究本金<select value={capital} onChange={e=>setCapital(Number(e.target.value) as Capital)}>
        {V2_AMOUNTS.map(n=><option key={n} value={n}>${n.toLocaleString('en-US')}</option>)}
      </select></label>
      <label>研究窗口<select value={days} onChange={e=>setDays(Number(e.target.value) as WindowDays)}>
        {V2_WINDOWS.map(n=><option key={n} value={n}>近 {n} 日</option>)}
      </select></label>
      <button type="button" onClick={()=>retry(n=>n+1)} disabled={!current} aria-label="刷新日线研究">
        <Icon name="refresh" size={15}/>刷新
      </button>
    </div>
    <p className={css.note}>TQQQ · 拆股调整，不含分红 · 预热 50 日 · 单边费率 0.1% · 零滑点</p>
    <div aria-busy={!current}>
      {!current?<p className={css.message} role="status">正在读取 v2 快照…</p>:
        'snapshot' in current?<StudyTable base={base} study={current.snapshot} stale={current.status==='stale'}/>:
          <p className={css.message} role={current.status==='empty'?'status':'alert'}>{issues[current.status]}</p>}
    </div>
  </div>;
}

export function ResearchStudyV2({base,onDenied}:StudyProps){
  const [open,setOpen]=useState(false);
  const id=useId();
  return <section className={css.panel} aria-label="Lab 日线研究">
    <button type="button" className={css.toggle} aria-expanded={open} aria-controls={id} onClick={()=>setOpen(v=>!v)}>
      <Icon name="chart" size={18}/>
      <strong>日线研究对照 · v2</strong><span>8 种策略</span>
      <Icon name="chevron" size={16}/>
    </button>
    <div id={id} hidden={!open}>{open&&<OpenStudy base={base} onDenied={onDenied}/>}</div>
  </section>;
}
