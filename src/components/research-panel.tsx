'use client';

import { useState, type ReactNode } from 'react';
import type { ResearchPlan } from '../ai/research-plan';
import { calculateRecovery, type RecoveryInput } from '../ai/recovery';
import styles from './research-panel.module.css';

const statusLabels = { normal: '常规分档', paused: '暂停新增', resumed: '恢复首日', blocked: '仅供观察' };
const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const units = new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 });
const usd = (n: number | null) => n === null || !Number.isFinite(n) ? '—' : dollars.format(n);
const qty = (n: number) => units.format(n) + ' 股';
const ratio = (x: number | null) => x === null ? '—' : +(100 * x).toFixed(3) + '%';
const signed = (n: number | null) => n === null ? '—' : (n >= .005 ? '+' : '') + usd(Math.abs(n) < .005 ? 0 : n);

function Value({ label, children }: { label: string; children: ReactNode }) {
  return <div className={styles.value}><small>{label}</small><strong>{children}</strong></div>;
}

function Profit({ amount }: { amount: number | null }) {
  return <span className={amount === null || Math.abs(amount) < .005 ? '' : amount < 0 ? styles.loss : styles.gain}>
    {signed(amount)}
  </span>;
}

function Bids({ plan }: { plan: ResearchPlan }) {
  const watch = !plan.buyShares || plan.status === 'blocked' || plan.status === 'paused';
  const reached = plan.orders.flatMap(group=>group.orders).reduce((sum,o)=>
    sum+(plan.quote!==null && plan.quote<=o.price?o.shares:0),0);
  return <section className="card">
    <div className={styles.line}>
      <h3>五档低接</h3>
      <strong>{watch?'暂停买入':qty(plan.buyShares)}</strong>
    </div>
    {!watch && <p className={styles.note}>预留 {usd(plan.reserved)} · 剩余 {usd(Math.max(0,plan.available-plan.reserved))}</p>}
    {!watch && reached>0 && <p className={styles.message}>已触价 {qty(reached)}，请核对券商挂单和成交。</p>}
    {!plan.orders.length ? <p className={styles.note}>暂无分档报价</p> :
      <div className={styles.quoteHead}><span>档位</span><span>{watch?'观察价':'限价区间'}</span><span>数量</span></div>}
    {plan.orders.map(group=>{
      const total=group.orders.reduce((sum,item)=>sum+item.shares,0);
      const lowest=group.orders.at(-1)?.price;
      const highest=group.orders[0]?.price;
      const range=highest===undefined||lowest===undefined?'—'
        :highest===lowest?'≤ '+usd(highest):usd(lowest)+'–'+highest.toFixed(2);
      return <details className={styles.fold+' '+styles.ladder} key={group.sleeve}>
        <summary>
          <span>第 {group.sleeve} 档</span>
          <span>{range}</span>
          <strong>{watch?'—':qty(total)}</strong>
        </summary>
        <p className={styles.note}>目标跌幅 {ratio(group.center)} · 本档预算 {ratio(group.budgetPct)}</p>
        {!!group.orders.length && <table className={styles.table} aria-label={'第 '+group.sleeve+' 档限价明细'}>
          <thead><tr><th>{watch?'观察价':'限价'}</th><th>股数</th><th>金额（未含费）</th></tr></thead>
          <tbody>{group.orders.map(({price,shares},i)=><tr key={i}>
            <td>{usd(price)}</td><td>{watch?'—':units.format(shares)}</td>
            <td>{watch||!shares?'—':usd(price*shares)}</td>
          </tr>)}</tbody>
        </table>}
      </details>;
    })}
  </section>;
}

function TrailingLots({ plan }: { plan: ResearchPlan }) {
  const blocked=plan.status==='blocked';
  const sorted=[...plan.lots].sort((a,b)=>Number(b.triggered)-Number(a.triggered));
  const trailing=sorted.filter(l=>l.stop!==null && l.eligible).length;
  return <section className="card">
    <div className={styles.line}>
      <h3>移动止盈</h3>
      <strong>{blocked?'仅观察':plan.sellShares?'触发 '+qty(plan.sellShares):'未触发'}</strong>
    </div>
    {!sorted.length?<p className={styles.note}>暂无滚动仓</p>:<>
      <p className={styles.note}>滚动仓涨 16% 后，按前期高点回落 3% 跟踪。</p>
      <details className={styles.fold} open={plan.sellShares>0}>
        <summary><span>滚动仓 {sorted.length} 批</span><span className={styles.meta}>{trailing} 批跟踪中</span></summary>
        {sorted.map((lot,i)=>{
          const state=!lot.eligible?'待评估':lot.triggered?'触及止盈线':lot.stop!==null?'跟踪中':'等待激活';
          const pnl=plan.quote===null?null:lot.shares*plan.quote-lot.cost;
          return <div className={styles.lot} key={i}>
            <div className={styles.line}>
              <strong>第 {lot.sleeve} 档 · {qty(lot.shares)}</strong>
              <span className={lot.triggered?styles.warn:styles.meta}>{state}</span>
            </div>
            <small>{lot.day} · 成交均价 {usd(lot.price)}</small>
            <div className={styles.grid}>
              <Value label="激活价">{usd(lot.activation)}</Value>
              <Value label="跟踪高点">{usd(lot.peak)}</Value>
              <Value label="止盈线">{usd(lot.stop)}</Value>
              <Value label="浮动盈亏"><Profit amount={pnl}/></Value>
            </div>
          </div>;
        })}
        <p className={styles.note}>高点取买入次日至昨日的日线最高价，按最新报价复核触发。跳空可能降低成交价。</p>
      </details>
    </>}
  </section>;
}

const fields: [keyof RecoveryInput, string][] = [
  ['held','持仓股数'], ['average','原含费均价'], ['price','试算买价'], ['cash','试算现金'], ['reboundPct','目标反弹（%）']
];
const initialText = (value: number | null) => value === null || !Number.isFinite(value) ? '' : String(+value.toFixed(8));
const read = (value: string) => /^(?:\d+\.?\d*|\.\d+)$/.test(value.trim()) ? Number(value) : NaN;

function RecoveryCalculator({ plan }: { plan: ResearchPlan }) {
  const initial = {
    held: initialText(plan.held), average: initialText(plan.average), price: initialText(plan.quote),
    cash: initialText(plan.available), reboundPct: '8',
  };
  const [form, setForm] = useState(initial);
  const result = calculateRecovery({
    held: read(form.held), average: read(form.average), price: read(form.price), cash: read(form.cash),
    reboundPct: read(form.reboundPct),
  });
  return <section className="card">
    <div className={styles.line}>
      <h3>补仓回本试算</h3>
      <button type="button" className="text-button" onClick={()=>setForm(initial)}>重置</button>
    </div>
    <p className={styles.note}>按全部持仓和预留前的现金估算，与五档计划共用资金。</p>
    <div className={styles.inputs}>
      {fields.map(([key,label])=>
        <label key={key}>{label}
          <input inputMode="decimal" autoComplete="off" maxLength={22} placeholder="待填写"
            value={form[key]} onChange={e=>setForm({...form,[key]:e.target.value})}/>
        </label>)}
      <Value label="反弹目标价">{result?usd(result.targetPrice):'—'}</Value>
    </div>
    <div className={styles.results} aria-live="polite" aria-atomic="true">
      {!result?<p className={styles.note}>请输入持仓股数、均价、买价、可用现金和目标反弹幅度。</p>:<>
        <div className={styles.grid}>
          <Value label="回本所需补仓">{result.needed===null?'无法达标':qty(result.needed)}</Value>
          <Value label="现金最多可买">{qty(result.capacity)}</Value>
        </div>
        <p className={styles.message}>
          {result.needed===null?'目标反弹不足以覆盖交易费。'
            :!result.needed?'按目标价卖出即可回本。'
            :(result.needed>result.capacity?'现金不足，按可买的 ':'按补仓 ')+qty(result.trial)+' 试算，预留 '+usd(result.reserved)+'。'}
        </p>
        <div className={styles.grid}>
          <Value label="补仓后均价">{usd(result.newAverage)}</Value>
          <Value label="含费回本价">{usd(result.breakEven)}</Value>
          <Value label="原需反弹">{result.beforePct.toFixed(2)}%</Value>
          <Value label="补仓后需反弹">{result.afterPct.toFixed(2)}%</Value>
          <Value label="目标价净盈亏"><Profit amount={result.targetPnl}/></Value>
          <Value label="再跌 10% 净盈亏"><Profit amount={result.downPnl}/></Value>
        </div>
        <p className={styles.note}>不补仓时，再跌 10% 的净盈亏为 <Profit amount={result.downBefore}/>。</p>
      </>}
    </div>
    <details className={styles.fold}>
      <summary>试算假设</summary>
      <p className={styles.note}>按一次性卖出全部持仓估算。单边费用 0.1%，买入预留 0.2%（含费用），未计税和滑点。回本价向上取整至美分。</p>
      <p className={styles.note}>补仓会放大继续下跌时的损失。TQQQ 每日重置杠杆，指数回到前高也不保证回本。</p>
    </details>
  </section>;
}

export function ResearchPanel({ plan }: { plan: ResearchPlan }) {
  const rolling=Math.max(0,plan.held-plan.core);
  const share=plan.held>0?Math.min(1,Math.max(0,plan.core/plan.held)):0;
  const pnl=plan.quote!==null && plan.average!==null && plan.held>0?(plan.quote-plan.average)*plan.held:null;
  const change=plan.quote!==null && plan.prior!==null && plan.prior>0?(plan.quote/plan.prior-1)*100:null;
  const watch=plan.status==='blocked'||plan.status==='paused';
  const [reason,...moreReasons]=plan.reasons;
  return <section className={styles.panel} aria-label="TQQQ 两仓滚雪球">
    <section className="card">
      <div className={styles.line}>
        <h3>TQQQ</h3>
        <span className={watch?styles.warn:styles.tag}>{statusLabels[plan.status]}</span>
      </div>
      <div className={styles.quote}>
        <strong>{usd(plan.quote)}</strong>
        {change!==null && <span className={change>0?styles.gain:change<0?styles.loss:styles.meta}>
          {change>0?'+':''}{change.toFixed(2)}%
        </span>}
      </div>
      {reason && <p className={styles.message}>{reason}</p>}
      <div className={styles.grid}>
        <Value label="长持底仓">{qty(plan.core)}</Value>
        <Value label="滚动仓">{qty(rolling)}</Value>
      </div>
      {plan.held>0 && <div className={styles.track} aria-hidden="true"><div style={{width:share*100+'%'}}/></div>}
      <div className={styles.grid}>
        <Value label="持仓均价">{usd(plan.average)}</Value>
        <Value label="浮动盈亏"><Profit amount={pnl}/></Value>
        <Value label="可用现金">{usd(plan.available)}</Value>
        <Value label="待交收卖款">{usd(plan.pending)}</Value>
      </div>
      <details className={styles.fold}>
        <summary><span>行情与分仓</span><span className={styles.meta}>{qty(plan.held)}</span></summary>
        {moreReasons.map((r,i)=><p key={i} className={styles.note}>{r}</p>)}
        <div className={styles.grid}>
          <Value label="TQQQ 前收">{usd(plan.prior)}</Value>
          <Value label="ATR14 / 前收">{ratio(plan.vol)}</Value>
          <Value label="QQQ 前收">{usd(plan.qqqClose)}</Value>
          <Value label="QQQ 30 日均线">{usd(plan.sma30)}</Value>
        </div>
        {plan.asOf && <p className={styles.note}>日线截至 {plan.asOf.slice(0,10)}</p>}
        <p className={styles.note}>QQQ 收盘低于 30 日均线的 96% 时暂停买入，重回均线上方后恢复。</p>
        <p className={styles.note}>可用现金已扣除待交收卖款。浮动盈亏未扣卖出费用。</p>
        {plan.notes.map((note,i)=><p key={i} className={styles.note}>{note}</p>)}
      </details>
    </section>
    <Bids plan={plan}/>
    <TrailingLots plan={plan}/>
    <RecoveryCalculator key={[plan.asOf,plan.held,plan.average,plan.quote,plan.available].join('/')} plan={plan}/>
  </section>;
}
