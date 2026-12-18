import {useState} from 'react';
import type {useSchwab} from '../hooks/use-schwab';
import {accountRisk,authorizationClock,defaults,type Limits} from '../lib/account-risk';
import type {BrokerAccount} from '../lib/broker-portfolio';
import {beijingTime,formatters} from '../lib/format';
import {Button,Field,InfoRow} from './ui';
import css from './risk-center.module.css';

type Props={connection:ReturnType<typeof useSchwab>;masked:boolean};

function Controls({connection,masked,limits}:Props & {limits:Limits}) {
  const [message,setMessage]=useState('');
  async function save(next:Limits) {
    setMessage('');
    const ok=await connection.sync('limits',next,limits);
    setMessage(ok?'已保存到云端。':'未保存，请稍后重试。');
  }
  return <>
    <Button kind="secondary full" disabled={connection.busy} onClick={()=>void save({...limits,paused:!limits.paused})}>
      {limits.paused?'解除手动暂停':'暂停生成交易计划'}
    </Button>
    <details>
      <summary>计划风控参数</summary>
      {masked?<p>显示金额后可修改风控参数。</p>:<form key={JSON.stringify(limits)} onSubmit={e=>{
        e.preventDefault();
        const fields=new FormData(e.currentTarget);
        void save({...limits,cashFloor:Number(fields.get('floor')),minEquityPct:Number(fields.get('min'))});
      }}>
        <Field required label="额外保留现金（美元）" name="floor" step=".01" defaultValue={limits.cashFloor}/>
        <Field required label="保证金权益比例下限（%）" name="min" max={100} step=".01" defaultValue={limits.minEquityPct}/>
        <p>0 表示不设额外限制。保留现金会叠加到策略预留金额。权益比例低于下限时暂停新计划。</p>
        <button className="button primary full" disabled={connection.busy}>保存风控参数</button>
      </form>}
    </details>
    {message && <p role="status">{message}</p>}
  </>;
}

export function RiskCenter({connection,masked}:Props) {
  const {view,stream}=connection;
  if(!view || view.status==='setup') return null;
  const clock=authorizationClock(view.authorized);
  const limits=view.limits??defaults;
  const accounts=view.snapshot?.accounts??[];
  const a=accounts.length===1?accounts[0]:undefined;
  const {stops,available}=accountRisk(a,limits);
  const stale=view.snapshot && Date.now()-view.snapshot.at>720000;
  const blocks=[view.status!=='connected'?'请重新授权':null,view.warning,stale?'快照已过期':null,
    !a?'等待单一授权账户':a.mismatch,...stops,a?.orderLimitReached?'委托查询不完整':null,
    a?.orders.length?'有未完成订单':null,a && available==null?'缺少可交易现金':null].filter(Boolean);
  const {usd}=formatters(masked);
  return <section className={'card '+css.center} id="risk-center" aria-label="风控中心">
    <div className={css.line}><h2>风控中心</h2><strong className={blocks.length?css.warn:css.ok}>{blocks.length?'暂停计划':'账户检查通过'}</strong></div>
    <p>实盘只读。计划只使用现金，暂停后保留已有委托，模拟账户继续运行。</p>
    {blocks.length>0 && <p className={css.alert}>{[...new Set(blocks)].join(' · ')}</p>}
    {a && <InfoRow label="扣除额外预留后可用">{usd(available)}</InfoRow>}
    {view.status==='connected' && <Controls connection={connection} masked={masked} limits={limits}/>}
    <div className={css.line}><h3>实时连接</h3><small>前台自动重连</small></div>
    <div className={css.pair}>
      <span>行情 <b className={stream.quotes?css.ok:''}>{stream.quotes?'已订阅':'定时刷新'}</b></span>
      <span>订单 <b className={stream.orders?css.ok:''}>{stream.orders?'已订阅':'定时同步'}</b></span>
    </div>
    {stream.activity && <p>{stream.activity.label} · 北京 {beijingTime(stream.activity.at)}，最终状态请核对嘉信订单。</p>}
    {clock && <div className={clock.stage?css.alert:''}>
      <div className={css.line}><h3>嘉信授权</h3><b>{clock.hours>0?'预计剩余 '+clock.hours+' 小时':'请检查授权'}</b></div>
      <p>按 7 天估算，预计北京时间 {beijingTime(clock.expected)} 续期。请在电脑项目目录运行 <code>npm run schwab:login</code>。开启本机推送可提前收到提醒。</p>
    </div>}
  </section>;
}

export function AccountMonitor({account:a,masked}:{account:BrokerAccount;masked:boolean}) {
  const m=a.monitor;
  const {usd,pct,qty}=formatters(masked);
  if(!m) return <p>等待嘉信风险数据同步。</p>;
  const gross=m.longValue!=null && m.shortValue!=null?Math.abs(m.longValue)+Math.abs(m.shortValue):null;
  return <div className={css.monitor}>
    {a.type==='MARGIN' && <details open>
      <summary>保证金与融资</summary>
      <div className={css.pair}><span>权益比例<b>{pct(m.equityPct)}</b></span><span>维持余量<b>{usd(m.excess)}</b></span></div>
      <InfoRow label="账户权益">{usd(m.equity)}</InfoRow>
      <InfoRow label="维持保证金要求">{usd(m.maintenance)}</InfoRow>
      <InfoRow label="保证金余额">{usd(m.marginBalance)}</InfoRow>
      <InfoRow label="融资借方余额参考">{m.marginBalance==null?'—':usd(Math.max(0,-m.marginBalance))}</InfoRow>
      <InfoRow label="可用资金">{usd(m.funds)}</InfoRow>
      <InfoRow label="日内购买力">{usd(m.intraday)}</InfoRow>
      <InfoRow label="维持追缴 / Reg T">{usd(m.maintenanceCall)} / {usd(m.regTCall)}</InfoRow>
      <InfoRow label="账户应计利息">{usd(m.accrued)}</InfoRow>
      <InfoRow label="30 天已识别融资利息">{m.interest==null?'未识别':usd(m.interest)}</InfoRow>
      <p>维持余量按权益减维持要求计算。保证金余额按嘉信原值展示，借方参考取负余额的绝对值，实际计息借款请在嘉信核对。账户应计利息可能含其他利息。仅统计流水明确标记的融资扣息，未识别不代表零费用。</p>
    </details>}
    <details>
      <summary>期权权限与敞口 · {m.options.length} 项持仓</summary>
      <InfoRow label="审批等级">{m.optionLevel??'嘉信未返回 · 未确认'}</InfoRow>
      <p>请在嘉信 Profile → Margin &amp; Options 核对。<a href="https://www.schwab.com/content/how-to-apply-options-trading" target="_blank" rel="noreferrer">查看嘉信说明</a></p>
      <InfoRow label="多头市值">{usd(m.longValue)}</InfoRow>
      <InfoRow label="空头市值">{usd(m.shortValue)}</InfoRow>
      <InfoRow label="合计绝对市值">{usd(gross)}</InfoRow>
      <p>按市值绝对值合计，未经 Delta 调整，无法表示最大损失。空头存在被指派风险。</p>
      {m.options.map((o,i)=><article key={i}>
        <div className={css.line}><strong>{o.symbol}</strong><b>{usd(o.value)}</b></div>
        <small>多 {o.long==null?'—':qty(o.long)} · 空 {o.short==null?'—':qty(o.short)}</small>
        <small className={o.dte!=null && o.dte<=7?css.warn:''}>{o.expiry??'到期日未知'} {o.dte==null?'':o.dte<0?'已过到期日':o.dte===0?'今日到期':'还有 '+o.dte+' 天到期'}</small>
      </article>)}
    </details>
  </div>;
}
