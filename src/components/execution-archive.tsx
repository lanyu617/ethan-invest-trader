import {useMemo,useState} from 'react';
import {marketFor,saleResults,tradeDay,type Entry,type Market} from '../portfolio';
import {closeMap,followThrough,missedOrders,type ExecutionStats,type SavedPlan} from '../lib/execution-review';
import {formatters,beijingTime} from '../lib/format';
import css from './workbench.module.css';

const {usd,pct}=formatters(false);
const green=(v:number|null)=>!v?'':v>0?'positive':'negative';
function Path({day,price,market,quantity}:{day:string;price:number;market:Market|null;quantity?:number}){
  const closes=useMemo(()=>closeMap(market?.marks??[]),[market?.marks]);
  return <div className={css.path}>{followThrough(day,price,closes,market?.splits).map((v,i)=>
    <span key={i}>+{[1,5,10][i]} 日 <b className={green(v)}>{pct(v)}</b>
      {quantity!==undefined&&<small>{usd(v===null?null:v*price*quantity/100)}</small>}</span>)}</div>;
}
export function ExecutionArchive({rows,stats,entries,market,warning}:{
  rows:SavedPlan[];stats:ExecutionStats;entries:Entry[];market:Market|null;warning?:string
}){
  const [id,select]=useState('');
  const [offset,page]=useState(0);
  const [mode,modeTo]=useState('plans');
  const [include,includeUnmatched]=useState(false);
  const plan=rows.find(p=>p.id===id)??rows[0];
  const totals=Object.values(stats).reduce((a,p)=>({
    done:a.done+p.executed,all:a.all+p.planned,checked:a.checked+p.checked,cost:a.cost+p.slippage,
  }),{done:0,all:0,checked:0,cost:0});
  const sold=useMemo(()=>saleResults(entries,market).reverse(),[entries,market]);
  const missed=missedOrders(rows,include);
  const count=mode==='sold'?sold.length:missed.length;
  const start=Math.min(Math.max(0,Math.floor((count-1)/10)*10),offset);
  const fees=entries.reduce((sum,e)=>sum+e.fee,0);
  return <section className={'card '+css.box} aria-label="执行档案">
    <div className={css.title}><h2>执行档案</h2><small>本机 · {rows.length} 版计划</small></div>
    {warning&&<p role="alert">{warning}</p>}
    <div className={css.grid}>
      <div>已核实执行率<strong>{totals.checked?pct(totals.done/totals.checked*100):'—'}</strong></div>
      <div>成交 / 已核实<strong>{totals.done} / {totals.checked} 笔</strong></div>
      <div>成交偏差成本<strong>{totals.done?usd(totals.cost):'—'}</strong></div>
      <div>全部流水费用<strong>{usd(fees)}</strong></div>
    </div>
    <div role="group" aria-label="复盘方式" className="range-picker">
      {Object.entries({plans:'计划核对',sold:'卖出后走势',missed:'未成交模拟'}).map(([k,v])=>
        <button type="button" key={k} aria-pressed={mode===k} onClick={()=>{modeTo(k);page(0);}}>{v}</button>)}
    </div>
    {mode==='plans'?plan?<div>
      <select aria-label="历史交易计划" value={plan.id} onChange={e=>select(e.target.value)}>
        {rows.map((p,i)=><option key={p.id} value={p.id}>{p.day} · {p.ai?'AI 复核':'规则'} · 第 {rows.length-i} 版</option>)}
      </select>
      <p>计划生成于北京时间 {beijingTime(plan.asOf)} · TQQQ</p>
      {plan.tickets.map((t,i)=><div className={css.line} key={i}>
        <div><b>{t.side==='buy'?'买入':'卖出'} {t.shares} 股 × {usd(t.price)}</b><small>{t.check?.label??'待核对'}</small></div>
        {t.check?.average&&t.check.qty?<div>成交 {t.check.qty} 股 × {usd(t.check.average)}
          <small>偏差成本 {usd((t.check.average-t.price)*t.check.qty*(t.side==='buy'?1:-1))}</small></div>:<span>—</span>}
      </div>)}
    </div>:<p>从本机收到首份含委托的计划起记录，嘉信回执同步后自动核对。</p>:<>
      <p>{mode==='sold'?'按卖出成交价对比其后收盘价，正值表示卖出后上涨。':'默认仅展示已核实未成交的委托。百分比为之后的股价变化。金额为假设按计划价全部成交，相对未交易的盈亏差额，未扣费用，不计入实盘。'} 按美东交易日计算，缺收盘价时留空。</p>
      {mode==='missed'&&<><label className={css.check}><input type="checkbox" checked={include}
        onChange={e=>{includeUnmatched(e.target.checked);page(0);}}/>同时推演已过期且无匹配回执的计划</label>
        {include&&<p>无匹配回执的计划无法确认是否成交，仅供逐笔推演，不计入执行率。同一日的不同版本不能相加。</p>}</>}
      {!count&&<p>尚无符合条件的记录。</p>}
      {mode==='sold'?sold.slice(start,start+10).map(({entry:e})=><div key={e.id} className={css.item}>
        <b>{tradeDay(e)} · {e.symbol??'TQQQ'} 卖出 {usd(e.price)}</b>
        <Path day={tradeDay(e)} price={e.price} market={marketFor(market,e.symbol??'TQQQ')}/>
      </div>):missed.slice(start,start+10).map(({day,t,confirmed},i)=><div key={i} className={css.item}>
        <b>{day} · TQQQ {t.side==='buy'?'计划买入':'计划卖出'} {t.shares} 股 × {usd(t.price)}</b>
        <small>{confirmed?'已核实未成交':'无匹配回执 · 仅推演'}</small>
        <Path day={day} price={t.price} market={marketFor(market,'TQQQ')} quantity={t.side==='buy'?t.shares:-t.shares}/>
      </div>)}
      {count>10&&<div className={css.title}><button className="text-button" disabled={!start} onClick={()=>page(start-10)}>上一页</button>
        <small>{start+1}–{Math.min(start+10,count)} / {count}</small>
        <button className="text-button" disabled={start+10>=count} onClick={()=>page(start+10)}>下一页</button></div>}
    </>}
    <details><summary>核对范围与成本</summary>
      <p>本机按账户保留最近 500 版计划。仅统计唯一匹配的嘉信当日有效委托，部分成交按一笔执行。待核对、未匹配及仍挂单的 {totals.all-totals.checked} 笔不计入执行率。</p>
      <p>偏差成本按成交股数计，买贵或卖低为正。全部流水费用另列，已计入收益，不重复扣除。没有成交回执时不会根据行情推定成交。</p>
    </details>
  </section>;
}
