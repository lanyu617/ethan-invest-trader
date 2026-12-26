import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { history as valuations, type Entry, type Market } from '../portfolio';
import { labKeys, labNames, labStats, seed, type LabKey } from '../ai/strategy-lab';
import type { historyReview } from '../ai/history-review';
import type { PaperPoint } from '../ai/performance-types';
import { actualReturn, liveComparison, readTrials, rollingSummary, stability, trialReplay, type Trial } from '../ai/strategy-review';
import type { HistoryResult } from './research-history';
import css from './strategy-review.module.css';

export type ReviewScope={owner:string;account?:string;entries?:Entry[];market?:Market|null};
export const ReviewContext=createContext<ReviewScope>({owner:''});
type Comparison=Extract<HistoryResult,{kind:'daily'|'research'}>;
const pct=(n:number|null)=>n===null?'—':(n>=.005?'+':'')+n.toFixed(2)+'%';
const delta=(n:number|null)=>n===null?'—':(n>=.005?'+':'')+n.toFixed(2)+' 个百分点';
const storeKey=({owner,account}:ReviewScope)=>'ethan-trials-v1:'+JSON.stringify([owner,account??null]);
const title=(trial:Trial)=>trial.weight===100?labNames[trial.left]:
  labNames[trial.left]+' '+trial.weight+'% + '+labNames[trial.right]+' '+(100-trial.weight)+'%';
function trials(key:string){
  try{return readTrials(JSON.parse(localStorage.getItem(key)??'[]'));}catch{return [];}
}

type Reference={source:string;start:string;end:string;stats:Record<LabKey,{median:number;worst:number}>};
function useReference(data:Comparison,key:string,source:string){
  useEffect(()=>{
    if(data.points.length<21 || data.kind==='research' && data.status==='stale')return;
    const stats=Object.fromEntries(labKeys.map(k=>{
      const summary=rollingSummary(data.points,k);
      return [k,{median:summary.median21,worst:summary.worst?.gain}];
    }));
    try{
      localStorage.setItem(key+':history',JSON.stringify({source,start:data.points[0].day,end:data.points.at(-1)!.day,stats}));
    }catch{ /* The simulation still works without a saved reference. */ }
  },[data,key,source]);
}

export function LiveComparison({common,choice}:{common:Parameters<typeof liveComparison>[0];choice:LabKey}){
  const scope=useContext(ReviewContext);
  const key=storeKey(scope);
  const ref=useMemo(()=>{
    try{
      const v=JSON.parse(localStorage.getItem(key+':history')??'null') as Reference|null;
      return v && typeof v.source==='string' && typeof v.start==='string' && typeof v.end==='string' &&
        Number.isFinite(v.stats?.[choice]?.worst) && Number.isFinite(v.stats?.[choice]?.median)?v:null;
    }catch{return null;}
  },[key,choice]);
  const real=useMemo(()=>scope.entries&&scope.market?valuations(scope.entries,scope.market,true):[],
    [scope.entries,scope.market]);
  const result=liveComparison(common,choice,real);
  const reference=ref?.stats[choice];
  const alert=result.count===21&&reference&&result.gain<reference.worst;
  return <section className={'card '+css.panel} aria-label="线上模拟与实盘比较">
    <header><h2>线上模拟与实盘</h2><small>最近 {result.count} 个交易日</small></header>
    <p>{result.start} 收盘至 {result.end} 收盘。实盘按账户时间加权收益比较，缺少连续估值或期初净值时留空。</p>
    <div className={css.metrics}>
      <span>{labNames[choice]}模拟<b>{pct(result.gain)}</b></span>
      <span>同期实盘 TWR<b>{pct(result.actual)}</b></span>
      <span>模拟减实盘<b>{delta(result.difference)}</b></span>
      <span>历史 21 日中位数<b>{pct(reference?.median??null)}</b></span>
    </div>
    {ref&&reference?<p className={alert?css.watch:''}>
      上次回测为 {ref.source}，{ref.start} 至 {ref.end}。最差滚动 21 日 {pct(reference.worst)}。
      {alert?'近期模拟低于历史最差窗口。':''}
      {result.count<21?'待连续 21 日后比较偏离。':''}
      {ref.end>result.start&&ref.start<=result.end?'日期存在重合，不能作为样本外验证。':''}
    </p>:<p>在 $10,000 起点查看一次有效历史回测后，可比较历史 21 日表现。</p>}
    <details><summary>如何理解差异</summary>
      <p>历史按次日开盘价模拟，线上按信号后首个完整分钟开盘价模拟。实盘包含其他持仓及账户实际成交，差额不能归因于单一策略或执行偏差。</p>
    </details>
  </section>;
}

type Stamp={at:string;name:string;start:string;end:string;values:Record<LabKey,number>};
function Revision({data,choice}:{data:Extract<Comparison,{kind:'research'}>;choice:LabKey}){
  const context=useContext(ReviewContext);
  const key=storeKey(context)+':snapshot:'+data.snapshot.window;
  const [prior,change]=useState<{key:string;row?:Stamp}>();
  const current=data.snapshot;
  useEffect(()=>{
    const stamp:Stamp={name:'v'+current.modelVersion+' · 修订 '+current.revision,
      start:current.startDay,end:current.asOfTradingDay,at:current.computedAtUtc,
      values:Object.fromEntries(current.series.map(s=>[s.id,s.returnPct])) as Stamp['values']};
    try{
      const stored=JSON.parse(localStorage.getItem(key)??'[]');
      const valid:Stamp[]=Array.isArray(stored)?stored.filter(v=>v&&typeof v.name==='string'&&typeof v.at==='string'&&
        typeof v.start==='string'&&typeof v.end==='string'&&labKeys.every(k=>Number.isFinite(v.values?.[k]))):[];
      const older=valid.filter(v=>v.at<stamp.at);
      change({key,row:older[0]});
      if(!valid.some(v=>v.at>stamp.at))localStorage.setItem(key,JSON.stringify([stamp,...older.slice(0,1)]));
    }catch{change({key});}
  },[key,current]);
  const old=prior?.key===key?prior.row:undefined;
  return <p>{old?'上次同窗口快照 '+old.name+'（'+old.start+' 至 '+old.end+'）。'+
    (old.start===current.startDay && old.end===current.asOfTradingDay?
      labNames[choice]+' 的收益修订 '+delta(data.stats[choice].gain-old.values[choice])+'。':
      '上次收益 '+pct(old.values[choice])+'，日期不同，无法单独归因于修订。'):
    '本机尚无该窗口更早的研究快照。后续可比较同日期的版本变化。'}</p>;
}

export function StabilityReview({data,report,left,right}:{data:Comparison;report:NonNullable<ReturnType<typeof historyReview>>;left:LabKey;right:LabKey}){
  const context=useContext(ReviewContext);
  const key=storeKey(context);
  const check=useMemo(()=>stability(data.points,report,left,right),[data,report,left,right]);
  const [weight,choose]=useState(100);
  const [message,notify]=useState('');
  const stale=data.kind==='research'&&data.status==='stale';
  const version=data.kind==='research'?'Lab v'+data.snapshot.modelVersion+' · 修订 '+data.snapshot.revision:'嘉信原版日线';
  useReference(data,key,version);
  const archive=()=>{
    const recent=trials(key);
    const trial:Trial={id:crypto.randomUUID(),created:new Date().toISOString(),left,right,weight,
      version,start:data.points[0].day,end:data.points.at(-1)!.day,days:data.points.length,
      median21:check.median21,worst21:check.worst?.gain??null,gain:report.whole[left].gain};
    if(recent.some(r=>r.left===left&&r.weight===weight&&(weight===100||r.right===right)&&r.end===trial.end&&r.version===version)){
      notify('此规则和研究批次已在跟踪。');return;
    }
    if(recent.length>=12){notify('已保留 12 项，请先从上线后跟踪中移除不再需要的实验。');return;}
    try{
      localStorage.setItem(key,JSON.stringify([trial,...recent]));
      notify('已记录 '+title(trial)+'。切换到「上线后跟踪」查看后续表现。');
    }catch{notify('本机存储不可用，未建立实验。');}
  };
  return <section className={'card '+css.panel} aria-label="稳定性与独立模拟">
    <header><h2>稳定性 · {labNames[left]}</h2><strong className={css.score}>{check.score===null?'样本少':check.score+' / 100'}</strong></header>
    <div className={css.metrics}>
      <span>跑赢长持<b>{check.wins} / {check.blocks} 段</b></span>
      <span>最差连续 21 日<b>{pct(check.worst?.gain??null)}</b></span>
      <span>跑赢对照 B<b>{check.pairedWins} / {check.blocks} 段</b></span>
      <span>相对 B 中位超额<b>{delta(check.medianSpread)}</b></span>
    </div>
    {check.worst&&<p>最差窗口 {check.worst.from} 至 {check.worst.to}。相对 B 的最差分段超额为 {delta(check.worstSpread)}。</p>}
    {check.recent&&<p>末段单独观察（{check.recent.start} 至 {check.recent.end}）{pct(check.recent.gain)}，更早各段中位收益 {pct(check.recent.priorMedian)}。该段已包含在回测结果内。</p>}
    <details><summary>市况胜率与评分规则</summary>
      <div className={css.table}>
        <div><span>21 日分段</span><b>盈利段数</b><b>胜过 B</b></div>
        {check.phases.map(group=><div key={group.phase}>
          <span>{group.phase} · {group.count} 段</span><b>{group.count?group.positive+' / '+group.count:'—'}</b>
          <b>{group.count?Math.round(group.wins/group.count*100)+'%':'—'}</b>
        </div>)}
      </div>
      <p>每段 21 个交易日，不重叠。正收益段占 40 分，严格跑赢长持占 30 分，段内回撤不超过 10% 占 30 分，各按占比计入。少于三段不评分。最差连续窗口逐日滚动。分数仅描述这段历史。</p>
      {data.kind==='research'&&<Revision data={data} choice={left}/>}
    </details>
    <details><summary>新建独立模拟</summary>
      <p>从选择后的下一个交易日起，使用本机独立的 $10,000 模拟资金跟踪 A，也可将 A 和 B 的目标仓位加权。固定权重，使用线上记录的策略信号。实验不修改其他模拟盘，不产生实盘委托。</p>
      <label className={css.check}>A 权重
        <select value={weight} onChange={e=>{choose(Number(e.target.value));notify('');}}>
          {[100,75,50,25].map(n=><option value={n} key={n}>{n}% A + {100-n}% B</option>)}
        </select>
      </label>
      <button type="button" className={css.button} disabled={stale} onClick={archive}>开始独立模拟</button>
      {stale&&<p>研究快照已过期，请刷新后创建。</p>}
      {message&&<p role="status">{message}</p>}
    </details>
  </section>;
}

function TrialResult({trial,points,remove,real}:{trial:Trial;points:PaperPoint[];remove:()=>void;real:ReturnType<typeof valuations>}){
  const [confirm,ask]=useState(false);
  const {series,missing,first,versions}=useMemo(()=>trialReplay(trial,points),[trial,points]);
  const last=series.at(-1), sample=useMemo(()=>labStats(series).trend,[series]);
  const live=actualReturn(real,series.map(p=>p.day));
  const change=series.length>=21?100*(last!.equity.trend/(series.at(-22)?.equity.trend??seed)-1):null;
  const alert=trial.weight===100&&change!==null&&trial.worst21!==null&&change<trial.worst21;
  return <details>
    <summary>{title(trial)} · {last?pct(sample.gain):'等待收盘'}{alert?' · 低于历史最差窗口':''}</summary>
    <p>{trial.version} · {trial.start} 至 {trial.end} · {labNames[trial.left]} 历史收益 {pct(trial.gain)}。{trial.weight<100?'历史结果仅属于 A，组合不沿用该回测。':''}</p>
    <p>样本外跟踪自 {first} 起。{last?'已覆盖 '+series.length+' 日，截至 '+last.day+'。':'等待本机建立规则之后的完整线上样本。'}</p>
    {missing&&<p className={css.watch}>{missing} 缺少完整的目标仓位、收盘或撮合数据，已暂停续算。</p>}
    {last&&<>
      <p className={versions.size>1?css.watch:''}>线上模拟版本 {Array.from(versions).join('、')}。{versions.size>1?'跨版本数据可能受到规则变化影响。':''}</p>
      <div className={css.metrics}>
        <span>独立模拟<b>{pct(sample.gain)}</b></span>
        <span>同日实盘 TWR<b>{pct(live)}</b></span>
        <span>最大回撤<b>{pct(sample.drawdown)}</b></span>
        <span>模拟成交<b>{sample.trades} 笔</b></span>
      </div>
      <p>模拟权益 ${sample.equity.toFixed(2)}，持有 {last.book.trend.shares} 股。实盘按相同收盘区间计算账户时间加权收益，缺价、缺期初或缺入金记录时留空。</p>
      {trial.weight===100&&<p className={alert?css.watch:''}>最近 21 日 {pct(change)}，原始回测 21 日中位数 {pct(trial.median21)}，最差 {pct(trial.worst21)}。{alert?'近期已低于原回测最差窗口。':''}</p>}
    </>}
    <button type="button" className="text-button" onClick={()=>confirm?remove():ask(true)}>{confirm?'确认移除本机实验':'移除实验'}</button>
    {confirm&&<button type="button" className="text-button" onClick={()=>ask(false)}>取消</button>}
  </details>;
}

export function Trials({points}:{points:PaperPoint[]}){
  const scope=useContext(ReviewContext);
  const key=storeKey(scope);
  const [list,update]=useState(()=>trials(key));
  const [failed,error]=useState(false);
  const real=useMemo(()=>list.length&&scope.entries&&scope.market?valuations(scope.entries,scope.market,true):[],
    [list,scope.entries,scope.market]);
  if(!list.length)return null;
  return <section className={'card '+css.panel} aria-label="独立模拟跟踪">
    <header><h2>独立模拟跟踪</h2><small>本机 · {list.length} 项</small></header>
    <p>以在线实验的目标仓位和首个可成交分钟开盘价重新计算独立账户，买卖各计 0.1% 费用，仅用完整收盘日。每次查看时更新，期间缺价停止续算。历史与模拟成交时间不同。</p>
    {list.map(trial=><TrialResult key={trial.id} trial={trial} points={points} real={real} remove={()=>{
      const next=list.filter(t=>t.id!==trial.id);
      try{localStorage.setItem(key,JSON.stringify(next));update(next);}catch{error(true);}
    }}/>)}
    {failed&&<p role="alert">本机存储不可用，未移除实验。</p>}
  </section>;
}
