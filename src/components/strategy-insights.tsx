'use client';

import { useMemo, useState } from 'react';
import { leaderboard, reviewWindow, type Breakdown, type Horizon } from '../ai/strategy-comparison';
import { minuteGroups, type MinuteOutcome, type MinuteStatus, type Performance } from '../ai/performance-types';
import { minuteSlot } from '../ai/derivative-clock';
import css from './strategy-insights.module.css';

const money=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const signed=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',signDisplay:'exceptZero'});
const pct=(n:number,plus=false)=>(plus && n>=.005?'+':'')+Number(n.toFixed(2)).toFixed(2)+'%';
const tone=(v:number|null)=>v==null?'':v>0?'positive':v<0?'negative':'';
const amount=(v:number|null)=>v==null?'—':signed.format(v);
const periods=[30,60,90,0] as const;

function WindowSelector({value,onChange,all,label}:{value:Horizon;onChange:(n:Horizon)=>void;all:string;label:string}) {
  return <div role="group" aria-label={label} className={css.periods}>
    {periods.map(n=><button type="button" key={n} aria-pressed={n===value}
      onClick={()=>onChange(n)}>{n?n+' 日':all}</button>)}
  </div>;
}

export function StrategyBoard({data}:{data:Performance}) {
  const [count,range]=useState<Horizon>(0);
  const [sort,sortBy]=useState<'gain'|'drawdown'|'winRate'>('gain');
  const [net,charge]=useState(true);
  const {days,rows,skipped,ignored}=useMemo(()=>leaderboard(data,count,net),[data,count,net]);
  const ranked=rows.slice().sort((a,b)=>b[sort]-a[sort]);
  return <section className={'card '+css.board} aria-label="策略排行榜">
    <div className={css.heading}>
      <h2>策略排行榜</h2>
      <select aria-label="榜单排序" value={sort} onChange={e=>sortBy(e.target.value as typeof sort)}>
        <option value="gain">收益最高</option><option value="drawdown">回撤最小</option><option value="winRate">日胜率最高</option>
      </select>
    </div>
    <div className={css.controls}>
      <WindowSelector label="榜单区间" value={count} onChange={range} all="同期"/>
      <label><input type="checkbox" checked={net} onChange={e=>charge(e.target.checked)}/>扣除 AI 复核费</label>
    </div>
    {days.length>=2 && <p className={css.note} role="status">{days[0]} 至 {days.at(-1)} · {days.length-1} 个交易日 · {rows.length} 组可比</p>}
    {ignored.length>0 && <p className={css.alert}>最近 {ignored.length} 个收盘日所有组均缺估值，未列入排名。</p>}
    {ranked.length>0?<ol className={css.ranks}>
      {ranked.map((row,i)=><li key={row.name}>
        <div className={css.line}>
          <span className={css.index}>{i+1}</span><strong>{row.name}</strong>
          <strong className={tone(row.gain)}>{pct(row.gain,true)}</strong>
        </div>
        <div className={css.measures}>
          <span>最大回撤<b>{pct(row.drawdown)}</b></span>
          <span>日胜率<b>{pct(row.winRate)}</b></span>
          <span>成交<b>{row.trades===null?'—':row.trades+' 笔'}</b></span>
          <span>交易费<b>{row.fee===null?'—':money.format(row.fee)}</b></span>
        </div>
        {row.aiFee!==undefined && <p className={css.note}>AI 复核费 {row.aiFee==null?'记录不全':'$'+row.aiFee.toFixed(4)} · {net?'已扣除':'未扣除'}</p>}
      </li>)}
    </ol>:<p className={css.empty}>需要至少两个完整收盘点才能计算同期表现。仅展示有完整区间记录的策略。</p>}
    {!!skipped.length && <details className={css.explain}>
      <summary>未参与排名 · {skipped.length} 组</summary>
      {skipped.map(s=><div className={css.heading} key={s.name}>{s.name}<small>{s.reason}</small></div>)}
    </details>}
    <details className={css.explain}>
      <summary>榜单如何计算</summary>
      <p>使用当前模拟盘的跟踪记录，各组以起始日收盘净值为基准。同期从各组均开始跟踪后比较。固定窗口最多回溯指定交易日数，只有覆盖全区间的策略参与排名。</p>
      <p>回撤按区间内收盘净值相对前高的跌幅计算。日胜率为净值增加的天数占比。模拟成交已扣交易费，AI 复核费可单独扣除。旧记录缺少费用或成交明细时显示“—”。</p>
    </details>
  </section>;
}

const dimensions={regime:'市况',model:'AI 模型',version:'策略版本'};
function winRate(row:Breakdown) {
  const samples=row.wins+row.losses;
  return samples?pct(100*row.wins/samples):'—';
}
export function ReviewImpact({data}:{data:Performance}) {
  const [count,range]=useState<Horizon>(30);
  const [dimension,groupBy]=useState<keyof typeof dimensions>('regime');
  const result=useMemo(()=>reviewWindow(data,count),[data,count]);
  if(!result) return null;
  const {total:t,dates,split,net,difference,cost,unknown,gaps,initialMissing,paidReviews}=result;
  const values=[...split[dimension]];
  return <section className="card" aria-label="AI 分期复盘">
    <div className={css.heading}><h2>AI 分期复盘</h2><small>对比纯量化</small></div>
    <WindowSelector label="AI 复盘区间" value={count} onChange={range} all="全部"/>
    <p className={css.note}>{dates[0]} 至 {dates.at(-1)} · {dates.length} 个交易日</p>
    <div className={css.numbers}>
      <span>扣费后增量<strong className={tone(net)}>{amount(net)}</strong></span>
      <span>暂缓有效率<strong>{winRate(t)}</strong></span>
    </div>
    <p className={css.note}>区间盈亏差 {amount(difference)} · 已知复核费 ${cost.toFixed(4)}（{paidReviews} 次）</p>
    {(!!gaps || initialMissing) && <p className={css.alert}>{initialMissing?'缺期初估值。':''}{gaps>0 && gaps+' 天缺完整收盘数据。'}区间盈亏差待补齐。</p>}
    {!!unknown && <p className={css.alert}>{unknown} 次复核缺少费用记录，暂不计算扣费后增量。</p>}
    <p className={css.note}>复核 {t.reviews} 次 · 有效样本 {t.wins+t.losses} 天<br/>
      避免亏损 {money.format(t.avoided)} · 错过盈利 {money.format(t.missed)}</p>
    <div className={css.heading}>
      <h3>暂缓效果</h3>
      <select aria-label="暂缓效果分组" value={dimension} onChange={e=>groupBy(e.target.value as keyof typeof dimensions)}>
        {Object.entries(dimensions).map(([k,name])=><option key={k} value={k}>按{name}</option>)}
      </select>
    </div>
    {values.length?<div className={css.breakdown}>
      <div><span>{dimensions[dimension]}</span><span>样本</span><span>有效率</span><span>影响（USD）</span></div>
      {values.map(([key,row])=><div key={key}>
        <span>{key}</span><span>{row.wins+row.losses}</span><span>{winRate(row)}</span>
        <b className={tone(row.impact)}>{row.wins+row.losses?row.impact.toFixed(2):'—'}</b>
      </div>)}
    </div>:<p className={css.note}>区间内暂无可核实的 AI 复核。</p>}
    <details className={css.explain}><summary>如何理解暂缓有效率</summary>
      <p>只统计行情完整、撤单影响非零的收盘日。避免亏损的天数除以有效样本天数，衡量当日效果。未触价或影响为零不计入分母。</p>
      <p>当日影响按保留撤单至收盘估算。区间盈亏差包含前期仓位差异。市况按 TQQQ 拆股调整后的当日涨跌标记，涨跌不足 1% 归为震荡。样本较少时结果可能波动较大。</p>
    </details>
  </section>;
}

const tasks={paper:'TQQQ',short:'短线',derivatives:'期权期货',portfolio:'TQQQ',portfolioShort:'短线',portfolioDerivatives:'期权期货'};
const codes:Record<MinuteOutcome,string>={saved:'已保存',duplicate:'已处理',idle:'无需检查',skipped:'跳过本轮',
  waiting:'等待数据',pending:'等待嘉信起点',partial:'采样不全',stale:'错过时点',conflict:'写入冲突',failed:'执行失败'};
const east=new Intl.DateTimeFormat('zh-CN',{timeZone:'America/New_York',hourCycle:'h23',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
const time=(at:string)=>east.format(Date.parse(at));

export function CheckStatus({minute,data}:{minute?:MinuteStatus|null;data:Performance|null}) {
  if(!minute) return <p className={css.note}>暂未获取分钟检查状态</p>;
  const {enabled,at,status,coverage}=minute;
  const late=at && minuteSlot(Date.now()) && Date.now()-Date.parse(at)>180000;
  const missing=coverage && coverage.expected>coverage.completed;
  const note=!enabled?'分钟检查未启用':!at || !status?'暂无检查记录':late?'检查已延迟':status==='failed'?'本次检查失败':
    status==='partial'?'部分数据不全':missing?'检查有缺口':'本轮正常';
  const detail=data?.details[0],contract=data?.derivatives?.details[0],short=data?.short?.details[0];
  const notes=[detail?.incomplete && detail.note,contract?.option.incomplete && contract.option.note,
    contract?.future.incomplete && contract.future.note,short?.stock.gap && short.stock.note,short?.option.gap && short.option.note].filter(Boolean);
  return <details className={css.monitor} aria-label="模拟检查状态">
    <summary><span className={enabled && at && !late && !missing && status==='ok'?css.ok:css.alert}>{note}</span>
      {at && <span>最近 {time(at)} 美东</span>}
    </summary>
    {coverage && <p className={css.note}>{coverage.day} · 完成 {coverage.completed}/{coverage.expected} 次 · 缺 {coverage.expected-coverage.completed} 分钟</p>}
    <div className={css.health}>
      <div><span>模拟盘</span><span>本轮</span><span>最近成功</span></div>
      {minuteGroups.map((key,i)=>{
        const outcome=minute.summary?.[key],last=minute.lastSuccess?.[key];
        const ok=outcome && ['saved','duplicate','idle'].includes(outcome);
        return <div key={key}><span>{i>=3?'嘉信':'现金'} · {tasks[key]}</span>
          <span className={ok?css.ok:css.alert}>{outcome?codes[outcome]:'—'}</span>
          <span>{last?time(last):'—'}</span>
        </div>;
      })}
    </div>
    {!!notes.length && <p className={css.alert}>当前起点最近记录 · {[...new Set(notes)].join(' · ')}</p>}
    <p className={css.note}>常规交易时段每分钟检查，时间为美东。最近成功取近 7 天记录，含无需持仓检查的时点。部分完成也计入巡检次数，启用前的时段可能显示为缺失。</p>
  </details>;
}
