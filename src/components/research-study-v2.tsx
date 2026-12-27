'use client';

import {useEffect,useId,useMemo,useState,useRef,type PointerEvent} from 'react';
import {labNames} from '../ai/strategy-lab';
import {beijingTime} from '../lib/format';
import type {ResearchSnapshot} from '../research-contract';
import {assertFields,parseResearchSnapshotV2,V2_AMOUNTS,V2_MAX_BYTES,V2_WINDOWS,
  type ResearchSnapshotV2,type ResearchSeriesV2} from '../research-contract-v2';
import {studyDifference,studyPath,studyPlot,type StudyChoice,type StudyMode} from './research-study-metrics';
import {Icon} from './ui';
import css from './research-study-v2.module.css';

// Keep the UI list separate from the wider protocol allowlist.
const studySymbols=['TQQQ','TSLA'] as const satisfies readonly ResearchSnapshotV2['symbol'][];
type StudySymbol=typeof studySymbols[number];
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
export async function readStudyV2(capital:Capital,days:WindowDays,signal:AbortSignal,
  onDenied?:()=>void,symbol:StudySymbol='TQQQ'):Promise<ReadResult>{
  signal.throwIfAborted();
  if(!studySymbols.includes(symbol)||!V2_AMOUNTS.includes(capital)||!V2_WINDOWS.includes(days))return {status:'invalid'};
  let failure:'unavailable'|'invalid'='unavailable';
  try{
    const response=await fetch('/api/research/v2/latest?symbol='+symbol+'&capital='+capital+'&window='+days,{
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
    if(snapshot.symbol!==symbol || snapshot.initialCash!==capital || snapshot.window!==days)return {status:'invalid'};
    return {status:body.status,snapshot};
  }catch{
    signal.throwIfAborted();
    return {status:failure};
  }
}

export function studySync(base:ResearchSnapshot,study:ResearchSnapshotV2){
  if(study.symbol!=='TQQQ')return study.symbol+' 独立快照';
  if(base.asOfTradingDay!==study.asOfTradingDay)return '截止日与原表不同';
  if(base.inputHash!==study.inputHash || base.revision!==study.revision)return '数据批次与原表不同';
  return '与原表同批';
}

type FocusProps={study:ResearchSnapshotV2;choice:StudyChoice;choose:(id:StudyChoice)=>void};
const plain=(v:number)=>Number(v.toFixed(2)).toFixed(2)+'%';
const signed=(v:number)=>(v>=.005?'+':'')+Number(v.toFixed(2)).toFixed(2);

function StudyGraph({study,line,benchmark}:{study:ResearchSnapshotV2;line:ResearchSeriesV2;benchmark:ResearchSeriesV2}){
  const [mode,setMode]=useState<StudyMode>('returns');
  const [day,inspect]=useState<number>(study.window);
  const primary=useMemo(()=>studyPath(line,study.initialCash),[line,study]);
  const baseline=useMemo(()=>studyPath(benchmark,study.initialCash),[benchmark,study]);
  const plot=useMemo(()=>studyPlot(primary,baseline,mode),[primary,baseline,mode]);
  const {episode,points}=primary;
  const today=points[day],other=baseline.points[day];
  const selected=names[line.id];
  const label=mode==='returns'?'累计收益':'回撤';
  const readout=study.symbol+'，'+today.day+'，'+selected+' '+pct(today[mode])+'，长持 '+pct(other[mode]);
  function pointAt(e:PointerEvent<HTMLDivElement>){
    const bounds=e.currentTarget.getBoundingClientRect();
    if(bounds.width)inspect(Math.max(0,Math.min(study.window,Math.round(study.window*(e.clientX-bounds.left)/bounds.width))));
  }
  return <div className={css.graph}>
    <div className={css.graphHead}>
      <div role="group" className={css.switcher} aria-label="日线图表指标">
        {(['returns','drawdown'] as const).map(key=><button key={key} type="button"
          aria-pressed={mode===key} onClick={()=>setMode(key)}>{key==='returns'?'累计收益':'回撤'}</button>)}
      </div>
      {episode&&<button className={css.jump} type="button" onClick={()=>{setMode('drawdown');inspect(episode.trough);}}>定位回撤谷底</button>}
    </div>
    <div className={css.legend}>
      <span>{today.day}</span>
      <span><i/>{selected} <b>{pct(today[mode])}</b></span>
      <span><i/>长持 <b>{pct(other[mode])}</b></span>
    </div>
    <div className={css.plotGrid}>
      <div className={css.scale} aria-hidden="true">
        <span>{plain(plot.high)}</span>{plot.low!==plot.high&&<span>{plain(plot.low)}</span>}
      </div>
      <div className={css.plot} tabIndex={0} role="slider" aria-orientation="horizontal" aria-label={'逐日查看'+label}
        aria-valuemin={0} aria-valuemax={study.window} aria-valuenow={day} aria-valuetext={readout}
        onPointerDown={pointAt} onPointerMove={e=>{if(e.pointerType==='mouse'||e.buttons===1)pointAt(e);}}
        onKeyDown={e=>{
          const keys:Record<string,number>={Home:0,End:study.window,Escape:study.window,
            ArrowLeft:day-1,ArrowDown:day-1,ArrowRight:day+1,ArrowUp:day+1};
          if(!Object.hasOwn(keys,e.key))return;
          e.preventDefault();
          inspect(Math.max(0,Math.min(study.window,keys[e.key])));
        }}>
        <svg viewBox="0 0 1000 120" preserveAspectRatio="none" aria-hidden="true">
          <path d={'M0 '+plot.y(0)+'H1000'} stroke="var(--line)"/>
          <polyline points={plot.baseline} stroke="var(--muted)" strokeDasharray="5 3" strokeWidth="1.5"/>
          <polyline points={plot.primary} stroke="var(--accent)" strokeWidth="2"/>
          <path d={'M'+plot.x(day)+' 0V120'} stroke="var(--ink)" strokeDasharray="3 2"/>
        </svg>
        {[today,other].map((p,i)=><i key={i} style={{left:plot.x(day)/10+'%',top:plot.y(p[mode])/1.2+'%'}}/>)}
      </div>
    </div>
    <div className={css.dates}><span>起点 · 点图选日</span>
      <button type="button" onClick={()=>inspect(study.window)}>回到期末 · {study.asOfTradingDay}</button></div>
    <div className={css.readout}>
      {selected} {dollars.format(today.equity)} · 长持 {dollars.format(other.equity)}
    </div>
    {episode?<p className={css.note}>最大回撤从{episode.peak?' '+points[episode.peak].day+' ':'期初本金'}算起，
      {points[episode.trough].day} 见底。{episode.recovered===null?'期末仍未恢复。':
        points[episode.recovered].day+' 首次恢复，距谷底 '+(episode.recovered-episode.trough)+' 个交易日。'}</p>:
      <p className={css.note}>本段收盘权益未发生回撤。</p>}
  </div>;
}

function StudyFocus({study,choice,choose}:FocusProps){
  const line=study.series.find(s=>s.id===choice)!;
  const benchmark=study.series[0];
  const comparison=studyDifference(line,benchmark,study.initialCash);
  const n=study.window/21;
  return <div className={css.focus}>
    <div className={css.focusHead}>
      <label>对照策略
        <select aria-label="日线对照策略" value={choice} onChange={e=>choose(e.target.value as StudyChoice)}>
          {study.series.slice(1).map(s=><option key={s.id} value={s.id}>{names[s.id]}</option>)}
        </select>
      </label>
      <span>同本金、同区间，与 {study.symbol} 长持对照</span>
    </div>
    {comparison?<div className={css.analysis}>
      <StudyGraph key={choice} study={study} line={line} benchmark={benchmark}/>
      <div className={css.summary}>
        <dl className={css.metrics}>
          <div><dt>收益差 · 百分点</dt><dd>{signed(comparison.gain)}</dd>
            <small>{comparison.equity===0?'期末权益相同':'期末'+(comparison.equity>0?'多':'少')+' '+dollars.format(Math.abs(comparison.equity))}</small></div>
          <div><dt>最大回撤</dt><dd>{plain(line.drawdownPct)}</dd><small>长持 {plain(benchmark.drawdownPct)}</small></div>
          <div><dt>已扣交易成本</dt><dd>{dollars.format(line.costs)}</dd><small>占本金 {plain(comparison.costPct)}</small></div>
          <div><dt>日均仓位</dt><dd>{plain(line.exposurePct)}</dd><small>长持 {plain(benchmark.exposurePct)}</small></div>
        </dl>
        <p className={css.note}>{Math.abs(comparison.drawRelief)>=.005&&
          '最大回撤比长持'+(comparison.drawRelief>0?'浅 ':'深 ')+Math.abs(comparison.drawRelief).toFixed(2)+' 个百分点。'}
          按收盘净值，{line.maxDrawdownDays?'最长连续 '+line.maxDrawdownDays+' 个交易日低于前高。':'没有低于前高的交易日。'}年化波动率 {plain(line.volatilityPct)}。</p>
        {line.returnPct<0&&comparison.gain>0&&<p className={css.warning}>这段比长持少亏，期末仍低于本金。</p>}
        <details className={css.periods}>
          <summary>每 21 日一段 · {n} 段中 {Math.round(line.stabilityPct*n/100)} 段盈利</summary>
          <table aria-label="本段与长持的市况比较">
            <thead><tr><th>市况</th><th>策略均值</th><th>长持均值</th><th>跑赢 / 段数</th></tr></thead>
            <tbody>{line.periods.filter(p=>p.n>0).map(p=><tr key={p.name}><th scope="row">{p.name}</th>
              <td>{pct(p.strategy!)}</td><td>{pct(p.base!)}</td><td>{p.wins} / {p.n}</td></tr>)}</tbody>
          </table>
          <p className={css.note}>按长持表现划分市况。均值取各段收益的算术平均，跑赢只看同期收益差。</p>
        </details>
      </div>
    </div>:<p className={css.message} role="status">
      {!benchmark.trades?'长持基准未成交':names[line.id]+'未成交'}，本组不比较收益差和风险。可切换本金或窗口核对成交情况。
    </p>}
  </div>;
}

function StudyTable({base,study,stale,choice,choose}:FocusProps&{base:ResearchSnapshot;stale:boolean}){
  const focus=useRef<HTMLDivElement>(null);
  const sync=studySync(base,study);
  const sameSymbol=study.symbol==='TQQQ';
  const balances=study.series.flatMap(line=>line.values.map(p=>p[1]));
  const high=Math.max(study.initialCash,...balances),low=Math.min(study.initialCash,...balances);
  const y=(v:number)=>high===low?10:1+18*(high-v)/(high-low);
  return <>
    <div className={css.asOf} role="status">
      <strong>{study.startDay} 至 {study.asOfTradingDay} · 美东收盘</strong>
      <span className={stale?css.warning:!sameSymbol?css.independent:sync==='与原表同批'?css.synced:css.warning}>
        {stale?'已过期 · ':''}{sync}
      </span>
      <small>北京时间 {beijingTime(study.computedAtUtc)} 生成 · 模型 v{study.modelVersion} · 修订 {study.revision}</small>
      {!sameSymbol?<small>原表仍为 TQQQ。这里的收益差只在 {study.symbol} 内计算。</small>:
        sync!=='与原表同批'&&<small>本图只比较当前 v2 快照内的策略，不与原表计算收益差。</small>}
    </div>
    <div ref={focus} tabIndex={-1} aria-label="策略与长持对照" role="region">
      <StudyFocus study={study} choice={choice} choose={choose}/>
    </div>
    <table className={css.results} aria-label="八种日线策略表现">
      <colgroup><col/><col/><col/><col/></colgroup>
      <thead><tr>
        <th scope="col">策略<small>权益走势</small></th>
        <th scope="col">收益率<small>期末权益</small></th>
        <th scope="col">最大回撤<small>年化夏普</small></th>
        <th scope="col">交易成本<small>模拟成交</small></th>
      </tr></thead>
      <tbody>{study.series.map(line=><tr key={line.id} data-selected={line.id===choice}>
        <th scope="row">{line.id==='passive'?names[line.id]:
          <button type="button" aria-pressed={line.id===choice} aria-label={'对照'+names[line.id]} onClick={()=>{
            if(line.id==='passive')return;
            choose(line.id);
            focus.current?.focus({preventScroll:true});
            focus.current?.scrollIntoView({block:'nearest'});
          }}>{names[line.id]}</button>}
          <svg viewBox="0 0 88 20" aria-hidden="true" focusable="false">
            <path d={'M0 '+y(study.initialCash)+'H88'} stroke="var(--line)" strokeDasharray="3 2"/>
            <polyline points={'0,'+y(study.initialCash)+' '+line.values.map(([,v],i)=>
              (88*(i+1)/study.window).toFixed(2)+','+y(v).toFixed(2)).join(' ')}
              stroke="currentColor" strokeWidth="1.5" fill="none"/>
          </svg>
        </th>
        <td><b className={line.returnPct>0?'positive':line.returnPct<0?'negative':''}>{line.trades?pct(line.returnPct):'未成交'}</b>
          <small>{dollars.format(line.equity)}</small></td>
        <td>{line.trades?pct(line.drawdownPct):'—'}<small>{line.sharpe===null?'—':line.sharpe.toFixed(2)}</small></td>
        <td>{dollars.format(line.costs)}<small>{line.trades} 笔</small></td>
      </tr>)}</tbody>
    </table>
    <p className={css.note}>点策略名可切换上图。表内小图共用刻度，虚线为本金。夏普按无风险利率 0% 计算，波动接近零时显示“—”。</p>
  </>;
}

type StudyProps={base:ResearchSnapshot;onDenied?:()=>void};
function OpenStudy({base,onDenied}:StudyProps){
  const [symbol,setSymbol]=useState<StudySymbol>('TQQQ');
  const [capital,setCapital]=useState<Capital>(10000);
  const [days,setDays]=useState<WindowDays>(base.window);
  const [attempt,retry]=useState(0);
  const [choice,choose]=useState<StudyChoice>('momentum');
  // A new v1 read on return to the page also rechecks the expanded v2 slot.
  const request=useMemo(()=>({base,symbol,capital,days,attempt}),[base,symbol,capital,days,attempt]);
  const [reply,setReply]=useState<{request:typeof request;result:ReadResult}>();
  const current=reply?.request===request?reply.result:null;
  useEffect(()=>{
    const controller=new AbortController();
    const {signal}=controller;
    queueMicrotask(async()=>{
      if(signal.aborted)return;
      try{
        const result=await readStudyV2(request.capital,request.days,signal,onDenied,request.symbol);
        if(!signal.aborted)setReply({request,result});
      }catch{
        if(!signal.aborted)setReply({request,result:{status:'unavailable'}});
      }
    });
    return ()=>controller.abort();
  },[request,onDenied]);
  return <div className={css.body}>
    <div className={css.controls}>
      <label>研究标的<select value={symbol} onChange={e=>setSymbol(e.target.value as StudySymbol)}>
        {studySymbols.map(ticker=><option key={ticker} value={ticker}>{ticker}</option>)}
      </select></label>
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
    {(capital!==10000||days!==base.window)&&<div className={css.align}>
      <span>TQQQ 原表 $10,000 · {base.window} 日。整股交易可能留下现金。</span>
      <button type="button" onClick={()=>{setCapital(10000);setDays(base.window);}}>沿用原表本金和窗口</button>
    </div>}
    <p className={css.note}>{symbol} · 拆股调整，不含分红 · 预热 50 日 · 单边 0.1% · 零滑点</p>
    <div aria-busy={!current}>
      {!current?<p className={css.message} role="status">正在读取 {symbol} 的 v2 快照…</p>:
        'snapshot' in current?<StudyTable base={base} study={current.snapshot} choice={choice} choose={choose} stale={current.status==='stale'}/>:
          <p className={css.message} role={current.status==='empty'?'status':'alert'}>
            {current.status==='empty'&&<strong>{symbol} · ${capital.toLocaleString('en-US')} · 近 {days} 日　</strong>}
            {issues[current.status]}
          </p>}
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
