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
  return <section className={styles.card}>
    <div className={styles.line}>
      <h3>五档委托明细</h3>
      <strong>{watch ? '暂无买单' : '合计 ' + qty(plan.buyShares)}</strong>
    </div>
    <p className={styles.note}>
      {watch ? '仅显示观察价，不生成买入委托。' : '展开各档查看限价和整股数。预算比例按各档净值计算。'}
      {plan.status === 'resumed' && ' 恢复首日按前收试算，暂停常规跌幅分档。'}
    </p>
    {!watch && <p className={styles.note}>参考价已到或低于限价的合计 {qty(reached)}。请逐档核对券商挂单与成交记录，避免重复下单。</p>}
    {!plan.orders.length && <p className={styles.note}>暂无分档数据。</p>}
    {plan.orders.map(group => {
      const total = group.orders.reduce((sum, item) => sum + item.shares, 0);
      return <details className={styles.fold} key={group.sleeve}>
        <summary>
          第 {group.sleeve} 档
          <span className={styles.meta}>{watch ? '观察' : qty(total)}</span>
          <small>目标跌幅 {ratio(group.center)} · 预算 {ratio(group.budgetPct)}</small>
        </summary>
        {!group.orders.length ? <p className={styles.note}>本档暂无委托。</p> :
          <table className={styles.table} aria-label={'第 ' + group.sleeve + ' 档限价明细'}>
            <thead><tr><th>{watch ? '观察价' : '限价'}</th><th>整股数</th><th>金额（未含费）</th></tr></thead>
            <tbody>{group.orders.map(({price, shares}, i) =>
              <tr key={i}><td>{usd(price)}</td><td>{watch ? 0 : units.format(shares)}</td>
                <td>{watch || !shares ? '—' : usd(price * shares)}</td></tr>)}</tbody>
          </table>}
      </details>;
    })}
  </section>;
}

function TrailingLots({ plan }: { plan: ResearchPlan }) {
  const blocked = plan.status === 'blocked';
  const sorted = [...plan.lots].sort((a,b) => Number(b.triggered) - Number(a.triggered));
  const trailing = sorted.filter(l => l.stop !== null && l.eligible).length;
  return <section className={styles.card}>
    <div className={styles.line}><h3>移动止盈</h3><strong>{blocked ? '仅供观察' : '触发 ' + qty(plan.sellShares)}</strong></div>
    <p className={styles.note}>底仓不参与。按买入日之后、今天之前的日线最高价核对，涨 16% 激活，回落 3% 跟踪。按最新报价复核，无法还原盘中触及后反弹，跳空时成交价可能更低。</p>
    {sorted.length === 0 ? <p className={styles.note}>暂无可核对的滚动批次。</p> :
      <details className={styles.fold}>
        <summary>查看 {sorted.length} 个批次<span className={styles.meta}>{trailing} 批跟踪中</span></summary>
        {sorted.map((lot, i) => {
          const state = !lot.eligible ? '暂未纳入' : lot.triggered ? '触及止盈线' : lot.stop !== null ? '跟踪中' : '等待激活';
          const pnl = plan.quote === null ? null : lot.shares * plan.quote - lot.cost;
          return <div className={styles.lot} key={i}>
            <div className={styles.line}>
              <strong>第 {lot.sleeve} 档 · {qty(lot.shares)}</strong>
              <span className={lot.triggered ? styles.warn : styles.gain}>{state}</span>
            </div>
            <small>{lot.day}　成交均价 {usd(lot.price)}</small>
            <div className={styles.grid}>
              <Value label="激活价">{usd(lot.activation)}</Value>
              <Value label="跟踪高点">{usd(lot.peak)}</Value>
              <Value label="止盈线">{usd(lot.stop)}</Value>
              <Value label="浮动盈亏"><Profit amount={pnl}/></Value>
            </div>
          </div>;
        })}
      </details>}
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
  return <section className={styles.card}>
    <div className={styles.line}><h3>补仓回本试算</h3><small>仅在本机计算</small></div>
    <p className={styles.note}>
      默认按全部 TQQQ 持仓和本次预留前的现金试算，独立于上方委托。结果只反映现金约束，不能与委托叠加使用。
    </p>
    <div className={styles.inputs}>
      {fields.map(([key, label]) =>
        <label key={key}>{label}
          <input inputMode="decimal" autoComplete="off" maxLength={22} placeholder="待填写"
            value={form[key]} onChange={e => setForm({...form, [key]:e.target.value})}/>
        </label>)}
      <button type="button" className={styles.reset} onClick={() => setForm(initial)}>恢复默认值</button>
    </div>
    <div className={styles.results} aria-live="polite" aria-atomic="true">
      {!result ? <p className={styles.note}>请填写已有股数、正数均价和至少 $0.01 的买价。现金可为零，反弹幅度为 0% 至 1,000%。</p> :
        <>
          <div className={styles.grid}>
            <Value label="达标所需补仓">{result.needed === null ? '无法达标' : qty(result.needed)}</Value>
            <Value label="现金可覆盖">{qty(result.capacity)}</Value>
          </div>
          <p className={styles.message}>
            {result.needed === null ? '目标反弹不足以覆盖新增股份的双边费用，按不补仓计算。'
              : !result.needed ? '按目标价卖出原持仓即可覆盖成本，无需补仓。'
              : result.needed > result.capacity ? '现金不足以达标，下方仅试算可覆盖的 ' + qty(result.trial) + '。'
              : '按新增 ' + qty(result.trial) + ' 试算。'}
          </p>
          <div className={styles.grid}>
            <Value label="试算占用现金">{usd(result.reserved)}</Value>
            <Value label="试算后含费均价">{usd(result.newAverage)}</Value>
            <Value label="原需反弹">{result.beforePct.toFixed(2)}%</Value>
            <Value label="试算后需反弹">{result.afterPct.toFixed(2)}%</Value>
            <Value label="含费回本卖价">{usd(result.breakEven)}</Value>
            <Value label="目标价">{usd(result.targetPrice)}</Value>
            <Value label="目标价净盈亏"><Profit amount={result.targetPnl}/></Value>
            <Value label="再跌 10% 净盈亏"><Profit amount={result.downPnl}/></Value>
          </div>
          <p className={styles.note}>若从试算买价再跌 10%，不补仓时净盈亏为 <Profit amount={result.downBefore}/>。</p>
        </>}
    </div>
    <p className={styles.note}>单边费用 0.1%，买入预留 0.2% 缓冲，已含买入费用。按一次性全部卖出估算，未计税和滑点。回本价向上取整至美分。</p>
  </section>;
}

export function ResearchPanel({ plan }: { plan: ResearchPlan }) {
  const rolling = Math.max(0, plan.held - plan.core);
  const share = plan.held > 0 ? Math.min(1, Math.max(0, plan.core / plan.held)) : 0;
  const pnl = plan.quote !== null && plan.average !== null && plan.held > 0 ? (plan.quote - plan.average) * plan.held : null;
  return <section className={styles.panel} aria-label="TQQQ 两仓滚雪球">
    <div className={styles.card}>
      <div className={styles.line}>
        <span className="eyebrow">TQQQ</span>
        <span className={plan.status === 'blocked' || plan.status === 'paused' ? styles.warn : styles.gain}>
          {statusLabels[plan.status]}
        </span>
      </div>
      <h2>两仓滚雪球</h2>
      <p className={styles.note}>仅供参考，不会自动交易。{plan.asOf && ' 完整日线截至 ' + plan.asOf.slice(0,10) + '。'}</p>
      {plan.reasons.map((reason,i) => <p key={i} className={styles.message}>{reason}</p>)}
      <div className={styles.grid}>
        <Value label="TQQQ 参考价">{usd(plan.quote)}</Value>
        <Value label="TQQQ 前收">{usd(plan.prior)}</Value>
        <Value label="QQQ 前收">{usd(plan.qqqClose)}</Value>
        <Value label="QQQ 30 日均线">{usd(plan.sma30)}</Value>
      </div>
      <p className={styles.note}>QQQ 收盘低于 30 日均线的 96% 时暂停新增，收盘重回均线上方后恢复。TQQQ 的 14 日平均真实波幅占前收 {ratio(plan.vol)}。</p>
    </div>
    <section className={styles.card}>
      <div className={styles.line}><h3>持仓与交收</h3><strong>{qty(plan.held)}</strong></div>
      {plan.held > 0 && <div className={styles.track} aria-hidden="true"><div style={{width: share * 100 + '%'}}/></div>}
      <div className={styles.grid}>
        <Value label="长持底仓"><span className={styles.gain}>{qty(plan.core)}</span></Value>
        <Value label="滚动仓"><span className={styles.warn}>{qty(rolling)}</span></Value>
        <Value label="持仓均价">{usd(plan.average)}</Value>
        <Value label="浮动盈亏"><Profit amount={pnl}/></Value>
        <Value label="待交收卖款">{usd(plan.pending)}</Value>
        <Value label="策略可用现金">{usd(plan.available)}</Value>
        <Value label="本次委托预留">{usd(plan.reserved)}</Value>
        <Value label="预留后剩余">{usd(Math.max(0,plan.available-plan.reserved))}</Value>
      </div>
      <p className={styles.note}>待交收卖款暂不用于买入。浮动盈亏未扣卖出费用。</p>
    </section>
    <Bids plan={plan}/>
    <TrailingLots plan={plan}/>
    <RecoveryCalculator key={[plan.asOf,plan.held,plan.average,plan.quote,plan.available].join('/')} plan={plan}/>
    <aside className={styles.risk}>
      <strong>留意连续下跌风险</strong>
      <p>加仓能降低均价，也会增加继续下跌时的损失。TQQQ 每日重置杠杆，指数恢复前高也不保证持仓回本。</p>
      {plan.notes.map((note,i) => <p key={i}>{note}</p>)}
    </aside>
  </section>;
}
