import {AccountMonitor} from './risk-center';
import { useState } from 'react';
import type { useSchwab } from '../hooks/use-schwab';
import { beijingTime, formatters } from '../lib/format';
import { Button, Icon, InfoRow } from './ui';
import styles from './schwab-panel.module.css';

export function SchwabPanel({ connection, masked }: { connection: ReturnType<typeof useSchwab>; masked: boolean }) {
  const { view, busy, sync } = connection;
  const [selected, setSelected] = useState('');
  const [confirm, setConfirm] = useState(false);
  if (!view) return null;
  const snapshot = view.snapshot;
  const accounts = snapshot?.accounts ?? [];
  const account = accounts.find(a => a.id === selected) ?? accounts[0];
  const { usd, qty } = formatters(masked);
  const count = (n: number | null) => n == null ? '—' : qty(n);
  const price = (n: number | null) => masked || n == null ? usd(n) : '$' + n.toLocaleString('en-US', { maximumFractionDigits: 6 });
  return <section className={'card ' + styles.panel} id="broker-account" aria-label="嘉信账户">
    <div className={styles.line}><h2>嘉信账户</h2><span className={styles.badge}>云端只读</span></div>
    <p>持仓和订单来自嘉信。收益按成交与报价计算。</p>
    {view.status === 'setup' && !view.warning && <p>请先配置 Supabase 并启用嘉信云端任务。</p>}
    {view.status === 'login' && <p>请在本机项目目录运行 <code>npm run schwab:login</code>，完成授权后点击同步。</p>}
    {view.warning && <p role="alert">{view.warning}{snapshot && ' 以下为上次成功同步的数据。'}</p>}
    {view.status !== 'setup' && <div className={styles.line}>
      <small>{snapshot ? '同步于 ' + beijingTime(snapshot.at) : '尚无快照'}</small>
      <Button kind="secondary" disabled={busy} onClick={() => void sync('refresh')}><Icon name="refresh" size={16}/>{busy ? '同步中' : '立即同步'}</Button>
    </div>}
    {account && <>
      {accounts.length > 1 ? <select aria-label="选择嘉信账户" value={account.id} onChange={e => setSelected(e.target.value)}>
        {accounts.map(a => <option key={a.id} value={a.id}>{a.type} · 尾号 {a.suffix}{accounts.some(b => b.id !== a.id && b.suffix === a.suffix) && ' · 标识 ' + a.id.slice(0, 4)}</option>)}
      </select> : <h3>{account.type} · 尾号 {account.suffix}</h3>}
      <InfoRow label="账户净值">{usd(account.liquidation)}</InfoRow>
      <InfoRow label="现金余额">{usd(account.cash)}</InfoRow>
      <InfoRow label="可交易现金">{usd(account.available)}</InfoRow>
      {account.buyingPower !== null && <InfoRow label="购买力">{usd(account.buyingPower)}</InfoRow>}
      {account.lastBalancedAt && <p>最近对平 · 北京 {beijingTime(account.lastBalancedAt)}</p>}
      {connection.stream.activity && <p role="status">{connection.stream.activity.label} · {
        !snapshot || snapshot.at<connection.stream.activity.at || view.warning ? '等待新快照核对' :
          account.mismatch?'已同步，差异待核对':'已同步，现金和持仓已对平'}</p>}
      {account.mismatch && <div role="alert">
        <strong>{account.mismatch}</strong>
        {!masked&&account.history?.issues?.map((issue,i)=><p key={i}>{issue.day?'美东 '+issue.day+' · ':''}{issue.symbol?issue.symbol+' · ':''}{issue.reason}</p>)}
        {masked?<p>已隐藏对账差异。</p>:!!account.reconciliation?.length && <>
          <p>差额按嘉信减去流水计算。股数比较多仓，空仓另列。</p>
          {account.reconciliation.map((d,i)=>{
            const format=(n:number|null)=>d.symbol?count(n)+' 股':usd(n);
            return <article key={i}>
              <div className={styles.line}><strong>{d.symbol||'现金'}</strong>
                <strong>差额 {d.delta!==null&&d.delta>0?'+':''}{format(d.delta)}</strong></div>
              <small>流水 {format(d.recorded)} · 嘉信 {format(d.broker)}{d.short?' · 空仓 '+format(d.short):''}</small>
            </article>;
          })}
        </>}
        <p>收益统计和交易试算已暂停。请核对最近成交、出入金或拆股，再点「立即同步」。</p>
      </div>}
      <AccountMonitor account={account} masked={masked}/>
      <details open>
        <summary>当前持仓 · {account.positions.length}</summary>
        {account.positions.map((p, i) => <article key={i}>
          <div className={styles.line}><strong>{p.symbol}</strong><strong>{usd(p.value)}</strong></div>
          <small>多仓 {count(p.long)} · 空仓 {count(p.short)} · 均价 {price(p.average)}</small>
        </article>)}
      </details>
      <details>
        <summary>未完成订单 · {account.orders.length}</summary>
        <p>近 180 天提交，含待触发和状态待确认的订单。</p>
        {account.orderLimitReached && <p role="alert">达到查询上限，可能缺少较早的订单。</p>}
        {account.orders.map((o, i) => <article key={i}>
          <div className={styles.line}><strong>{o.kind}</strong><small>{o.status}</small></div>
          {o.legs.map((leg, j) => <div key={j}>{leg.symbol} · {leg.action} {count(leg.quantity)}</div>)}
          <small>剩余 {count(o.remaining)}{o.price != null && ' · 委托价 ' + price(o.price)}{o.stop != null && ' · 触发价 ' + price(o.stop)}</small>
          {o.at && <small>{beijingTime(o.at)}</small>}
        </article>)}
      </details>
      <details>
        <summary>近 60 天成交 · {account.trades.length}</summary>
        <p>按北京时间显示，右侧为每笔交易的净额。</p>
        {account.trades.map((t, i) => <article key={i}>
          <div className={styles.line}><small>{beijingTime(t.at)} · {t.status}</small><strong>{usd(t.net)}</strong></div>
          {t.legs.map((leg, j) => <div key={j}>{leg.symbol} · {leg.amount == null ? '数量未知' : (leg.amount > 0 ? '买入 ' : leg.amount < 0 ? '卖出 ' : '') + qty(Math.abs(leg.amount))} × {price(leg.price)}</div>)}
        </article>)}
      </details>
    </>}
    {view.status === 'connected' && <p>云端每 5 分钟自动同步，关闭页面后继续运行。{view.authorized && '授权于 ' + beijingTime(view.authorized) + '（北京时间）。'}</p>}
    {(view.status === 'connected' || snapshot) && <>
      {confirm ? <>
        <p>将停止自动同步并删除云端嘉信凭据、令牌和快照。撤销嘉信端授权需在嘉信账户中操作。</p>
        <div className={styles.line}>
          <Button kind="secondary" onClick={() => setConfirm(false)}>取消</Button>
          <Button disabled={busy} onClick={() => { setConfirm(false); void sync('disconnect'); }}>确认断开</Button>
        </div>
      </> : <button className="text-button" disabled={busy} onClick={() => setConfirm(true)}>断开云端连接</button>}
    </>}
  </section>;
}
