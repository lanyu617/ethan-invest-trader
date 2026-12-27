import { useEffect, useMemo, useState } from 'react';
import { decisionMemory, memoryLimit, mergeDecisions, parseMemory, phaseName, readDecision, type ExecutionStats } from '../ai/decision-memory';
import type { AnalysisReport } from '../ai/types';
import type { Market } from '../portfolio';
import css from './strategy-review.module.css';
import {useDeviceRevision} from '../hooks/use-device-revision';

const labels={consider:'有条件考虑',avoid:'暂缓',observe:'观察'};
export function useDecisionMemory(owner:string,account:string|undefined,brokerOnly:boolean,reports:AnalysisReport[],
  market:Market|null|undefined,execution:ExecutionStats|undefined,masked:boolean){
  const revision=useDeviceRevision();
  const key='ethan-decisions-v1:'+JSON.stringify([owner,account??null]);
  const [cache,save]=useState<{key:string;rows:ReturnType<typeof mergeDecisions>;failed?:boolean}|null>(null);
  const [enabled,allow]=useState('');
  useEffect(()=>{
    if(masked || (brokerOnly&&!account))return;
    const rows=reports.flatMap(r=>readDecision(r,account)??[]);
    let merged=mergeDecisions([],rows);
    try{
      merged=mergeDecisions(JSON.parse(localStorage.getItem(key)??'[]'),rows);
      if(merged.length)localStorage.setItem(key,JSON.stringify(merged));
      save({key,rows:merged});
    }catch{save({key,rows:merged,failed:true});}
  },[owner,key,brokerOnly,account,reports,masked,revision]);
  const marks=market?.marks,splits=market?.splits;
  const result=useMemo(()=>decisionMemory(cache?.key===key&&!masked?cache.rows:[],
    marks?{marks,splits:splits??[],source:'',at:'',price:0}:null,execution),[cache,key,masked,marks,splits,execution]);
  const request=parseMemory({account,stats:result.stats});
  const clear=()=>{
    save(null);allow('');
    try{
      if(!brokerOnly||account)localStorage.removeItem(key);
      return true;
    }catch{return false;}
  };
  return {result,clear,request,enabled:enabled===key,toggle:(v:boolean)=>allow(v?key:''),failed:cache?.failed};
}

export function StrategyMemory({memory}:{memory:ReturnType<typeof useDecisionMemory>}){
  const {result:{rows,stats:{overall,similar,phase}}}=memory;
  if(!rows.length)return null;
  return <section className={'card '+css.panel} aria-label="AI 决策复盘">
    <header><h2>AI 决策复盘</h2><small>本机 {rows.length} 份</small></header>
    <p>按报告时的 TQQQ 报价与之后第 3 个交易日收盘比较。观察类单独计算，价格变化不代表实际盈亏。</p>
    <div className={css.table}>
      <div><span>已到期且可比</span><b>全部</b><b>相似市况</b></div>
      <div><span>考虑后下跌</span><b>{overall.fell} / {overall.consider}</b><b>{similar.fell} / {similar.consider}</b></div>
      <div><span>暂缓后上涨</span><b>{overall.rose} / {overall.avoid}</b><b>{similar.rose} / {similar.avoid}</b></div>
      <div><span>观察</span><b>{overall.observe}</b><b>{similar.observe}</b></div>
      <div><span>有匹配成交</span><b>{overall.executed}</b><b>{similar.executed}</b></div>
    </div>
    <p>{phase?'当前为'+phaseName[phase]+'组。按报告日前 5 个交易日涨跌幅分组，涨跌未达 3% 归为震荡。':'五日行情不全，暂无同类比较。'}同日多份报告可能重复反映同一行情。</p>
    {overall.fell>=3 && <p className={css.watch}>至少 3 次有条件考虑后走低，复盘时可检查当时的入场条件是否成立。</p>}
    {overall.rose>=3 && <p className={css.watch}>至少 3 次暂缓后上涨，可对照当时的风险限制和未成交原因。</p>}
    <details>
      <summary>最近判断与执行记录</summary>
      {rows.slice(0,12).map(r=><div className={css.item} key={r.id}>
        <span>{r.day} · {labels[r.verdict]}{r.regime?' · '+phaseName[r.regime]:''}</span>
        <strong>{r.move===null?'待收盘或缺价':(r.move>0?'+':'')+r.move.toFixed(2)+'%'}</strong>
        <small>{r.fill?'匹配成交 '+r.fill.executed+' / '+r.fill.planned+' 笔 · 已核对 '+r.fill.checked+' 笔'+(r.fill.executed?' · 偏差成本 $'+r.fill.slippage.toFixed(2):''):'未关联到本机计划回执'} · 观察至 {r.end}</small>
      </div>)}
      <p>本机保留最近 {memoryLimit} 份盘中有效判断摘要，清除本机报告时一并删除当前账户摘要。未关联不代表未执行。</p>
      {memory.failed && <p role="status">本机存储不可用，当前仅显示可读取的摘要。</p>}
    </details>
    {memory.request?<label className={css.check}><input type="checkbox" checked={memory.enabled} onChange={e=>memory.toggle(e.target.checked)}/>手动生成分析时附带上述统计计数</label>:
      <p>至少 3 份可比报告后，可选择向手动分析提供计数。</p>}
    {memory.enabled&&memory.request&&<p>服务端核对账户后，仅向模型附加复盘计数和市况分组。超过输入上限时自动省略，不新增模型调用。</p>}
  </section>;
}
