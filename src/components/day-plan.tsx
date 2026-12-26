'use client';
import { matchReceipt, receiptText } from '../ai/broker-orders';
import { newYorkDay } from '../ai/market-clock.mjs';
import { useState } from 'react';
import { matchOrders, sameRisk, type OrderMark } from '../ai/day-plan';
import type { DayOrder } from '../ai/day-orders';
import type { RiskSettings } from '../ai/types';
import type { useDayPlan } from '../hooks/use-day-plan';
import styles from './research-panel.module.css';
import css from './day-plan.module.css';

type Desk=ReturnType<typeof useDayPlan>;
const usd=(value:number)=>value.toLocaleString('en-US',{style:'currency',currency:'USD'});
const clock=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hourCycle:'h23',hour:'2-digit',minute:'2-digit'});
const time=(at:string)=>clock.format(Date.parse(at));
const marks={placed:'已挂单',partial:'部分成交',filled:'已成交',canceled:'已撤单'};

function OrderGroup({title,rows,desk,locked}:{title:string;rows:DayOrder[];desk:Desk;locked:boolean}) {
  const [more,setMore]=useState(false);
  if (!rows.length) return null;
  return <section className={css.group} aria-label={title}>
    <div className={styles.line}><h3>{title}</h3><small>{rows.length} 笔</small></div>
    {(more?rows:rows.slice(0,5)).map(order=>{
      const {id,side,price,shares,allocations}=order;
      const buy=side==='buy', mark=desk.today?.marked[id]?.mark;
      const label=buy?'买入限价':'卖出触发';
      return <div className={css.row} key={id}>
        <div className={css.type}><span className={buy?styles.tinted:css.sell}>{buy?'买入':'卖出'}</span>
          <small>{buy?'Limit':'Stop'}</small>
        </div>
        <div className={css.value}>
          <div><strong>{usd(price)}</strong><span>{shares} 股</span></div>
          <small>{buy?'委托额 ':'触发时约 '}{usd(price*shares)}</small>
        </div>
        {desk.brokerOnly && desk.today?<small className={css.readonly}>{matchReceipt(desk.today.plan,order,desk.orderFeed,desk.now).text}</small>:locked&&!mark?<small className={css.readonly}>仅核对</small>:<label className={css.mark}>
          <select aria-label={label+' '+price.toFixed(2)+' 状态'} value={mark??''}
            onChange={e=>desk.mark(order,e.target.value as OrderMark|'')}>
            <option value="">{order.review?'待核对':'未挂单'}</option>
            {Object.entries(marks).map(([key,text])=><option key={key} value={key}>{text}</option>)}
          </select>
        </label>}
        <small className={css.allocations}>{allocations.map(a=>
          (a.day?a.day+' · ':'')+a.sleeve+' 档'+(allocations.length>1?' '+a.shares+' 股':'')).join(' / ')}</small>
      </div>;
    })}
    {rows.length>5 && <button className={'text-button '+css.more} onClick={()=>setMore(!more)}>
      {more?'收起':'另有 '+(rows.length-5)+' 笔，展开全部'}
    </button>}
  </section>;
}

export function DayPlanCard({desk,masked,fingerprint,risk,previewId}:{
  desk:Desk;masked:boolean;fingerprint:string;risk:RiskSettings;previewId?:string;
}) {
  const {open,session,today,now,brokerOnly,orderFeed}=desk;
  const receipts=orderFeed?.day===newYorkDay(now)?orderFeed.items:[];
  const [confirmClear,setConfirmClear]=useState(false);
  const plan=today?.plan;
  const {tracked,changed,pending:orders}=today?matchOrders(brokerOnly?{...today,marked:{}}:today):{tracked:[],changed:false,pending:[]};
  const pending=desk.superseded?[]:orders;
  const expired=plan && now>=Date.parse(plan.expiresAt);
  const mismatch=plan && (plan.portfolioFingerprint!==fingerprint || !sameRisk(plan.risk,risk));
  const stale=!!(expired || mismatch || changed || plan?.blocked || desk.superseded);
  const review=pending.filter(o=>o.review);
  const status=!open?'休市':plan?.blocked?'仅观察':stale?'待更新':plan?.verdict
    ?(plan.id===desk.review?.id?'定时 AI 已复核':'AI 已复核'):plan?'策略计算':'常规盘';
  return <section id="today-plan" tabIndex={-1} className={'card '+css.card} aria-label="今日交易计划">
    <div className={styles.line}>
      <h2>今日交易计划</h2>
      <span className={stale?styles.warn:open?styles.tag:css.closed}>{status}</span>
    </div>
    <div className={css.session}>
      <span>{open?'常规盘':'下次开盘'} · {session.day.slice(5).replace('-','/')}</span>
      <span>北京 {time(session.start)}–次日 {time(session.end)}</span>
    </div>
    {masked?<p className={styles.note}>计划已随隐私模式隐藏。</p>:<>
      {brokerOnly && <p className={styles.note}>嘉信自动核对 · {orderFeed && orderFeed.complete && now-orderFeed.at<=720000?'北京 '+time(new Date(orderFeed.at).toISOString())+' 快照':'委托数据待更新'}。未匹配时请先查券商订单。</p>}
      {brokerOnly && receipts.length>0 && <details className={styles.fold}>
        <summary>今日嘉信委托 · TQQQ <span className={styles.meta}>{receipts.length} 笔</span></summary>
        {receipts.map((r,i)=><div key={i} className={css.digest}>
          <small>北京 {time(new Date(r.at).toISOString())} · {r.side==='buy'?'买入':'卖出'} {r.shares} 股 · {usd(r.price)}</small>
          <strong>{receiptText(r)}{!r.eligible?' · 仅供核对':''}</strong></div>)}
      </details>}
      {desk.warning && <p className={styles.message}>{desk.warning}</p>}
      {desk.syncError && today && <p className={styles.message}>提醒未同步，推送可能含已处理的委托。</p>}
      {!open?<p className={styles.note}>开盘后自动计算策略。可在设置中开启本机提醒。</p>
      :!plan?<p className={styles.note}>{desk.auto||'等待开盘行情，也可手动生成分析。'}</p>:<>
        <div className={css.head}>
          <strong>TQQQ {plan.quote!==null&&usd(plan.quote)}</strong>
          <small>北京 {time(plan.quoteAt)} 报价{!stale?' · '+time(plan.expiresAt)+' 前复核':''}</small>
        </div>
        {desk.superseded?<p className={styles.message}>其他设备已有更新的 AI 复核，请以最新计划为准。</p>
        :mismatch?<p className={styles.message}>持仓或参数已变化，更新计划后再核对新单。</p>
        :expired?<p className={styles.message}>报价已过期。更新后再挂新单，已挂 Day 单以 Schwab 为准。</p>:null}
        {plan.verdict && previewId && plan.id!==previewId && <p className={styles.note}>策略计算结果仅供比较，今日计划保留 AI 复核结果。</p>}
        {!desk.superseded && plan.reason && <p className={styles.note}>{plan.reason}</p>}
        {changed && <p className={styles.message}>原挂单与新计划不同，请先在 Schwab 核对余单。</p>}
        {!!plan.reserved && !stale && <div className={css.funds}><span>买单合计预留</span><strong>{usd(plan.reserved)}</strong></div>}
        {review.length>0 && !stale && <p className={styles.message}>报价已到或越过以下价位，先核对现价与成交。</p>}
        <OrderGroup title="已触价 · 待核对" rows={review} desk={desk} locked={true}/>
        <OrderGroup title="止盈卖出" rows={pending.filter(o=>!o.review&&o.side==='sell')} desk={desk} locked={stale}/>
        <OrderGroup title="限价买入" rows={pending.filter(o=>!o.review&&o.side==='buy')} desk={desk} locked={stale}/>
        <OrderGroup title="本机标记" rows={tracked.map(t=>t.order)} desk={desk} locked={false}/>
        {!desk.superseded && !pending.length && !tracked.length && !plan.reason && <p className={styles.note}>当前没有待挂委托。</p>}
        {tracked.some(t=>t.mark==='filled'||t.mark==='partial') && <p className={styles.note}>请等待嘉信同步，并在「成交」页核对实际价格和股数。</p>}
      </>}
    </>}
    {!masked && desk.recent.length>0 && <details className={styles.fold}>
      <summary>行情提醒<span className={styles.meta}>最近 {desk.recent.length} 次</span></summary>
      {desk.recent.map(item=><div key={item.tag} className={css.digest}>
        <small>{new Date(item.at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})} · 北京时间</small>
        <strong>{item.title}</strong><small>{item.body}</small>
      </div>)}
    </details>}
    <details className={styles.fold}>
      <summary>Schwab 委托规则<span className={styles.meta}>Day · {session.early?'提前收盘':'常规盘'}</span></summary>
      <p className={styles.note}>美东 {session.day} 09:30–{session.early?'13:00':'16:00'}。选择 Day，仅当日剩余常规时段有效。</p>
      <p className={styles.note}>买入用 Buy Limit。按已交收资金计算，卖款 T+1 交收后再用。核对 Settled Funds 和已有挂单。</p>
      <p className={styles.note}>卖出用 Sell Stop，按截至昨日已激活的滚动批次计算今日固定触发价。触发后转市价，成交价可能更低。</p>
      <p className={styles.note}>{brokerOnly?'按时间、方向、类型、价格和股数匹配独立 Day 单。同价多单、计划外委托请到嘉信核对。应用只读。':'请在 Schwab 下单。状态由你标记，仅保存在本机，不会修改账本。'}</p>
      {!masked && today && <div className={styles.line}>
        {confirmClear?<><button className={'text-button '+css.more} onClick={()=>{desk.clear();setConfirmClear(false);}}>{brokerOnly?'确认清除本机计划':'确认清除本机计划和标记'}</button>
          <button className="text-button" onClick={()=>setConfirmClear(false)}>取消</button></>
          :<button className="text-button" onClick={()=>setConfirmClear(true)}>清除本机计划</button>}
      </div>}
    </details>
  </section>;
}
