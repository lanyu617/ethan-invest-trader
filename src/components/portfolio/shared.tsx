import { useMemo } from 'react';
import type { AppState } from '../../core';
import type { Market, value } from '../../portfolio';
import { formatters } from '../../lib/format';
import { Icon } from '../ui';
import css from './asset-changes.module.css';

export interface PortfolioProps { managed?: boolean; state: AppState; market: Market | null; onAction: (action: string) => void }
export function LegacyNotice({ state }: { state: AppState }) {
  return state.ledger === undefined && (state.account || state.trades.length)
    ? <div className="notice">旧版记录已保留，请补录成交明细。</div> : null;
}

export function tone(n:number|null, masked:boolean) {
  return masked || n===null || Math.abs(n)<.005 ? '' : n>0 ? 'positive' : 'negative';
}
export function signed(n:number|null, masked:boolean, rate=false) {
  const {usd,pct}=formatters(masked);
  const v=n!==null && Math.abs(n)<.005 ? 0 : n;
  return (v!==null && v>0 && !masked?'+':'') + (rate?pct(v):usd(v));
}

const nyDay=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York'});
const quoteTime=new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false,timeZone:'Asia/Shanghai'});
function quoteSeries(market:Market|null) {
  if (!market || !market.price || !Number.isFinite(Date.parse(market.at))) return [];
  const at=Date.parse(market.at), today=nyDay.format(at);
  // Use the last completed US session before the quote date, adjusted for subsequent splits.
  const prior=(market.bars ?? market.marks.map(m=>({at:m.at,close:m.price}))).filter(b=>b.close>0 && Date.parse(b.at)<=at).slice(-23)
    .filter(b=>nyDay.format(Date.parse(b.at))<today).slice(-21)
    .map(b=>b.close/market.splits.reduce((n,s)=>Date.parse(s.at)>Date.parse(b.at) && Date.parse(s.at)<=at?n*s.ratio:n,1));
  return [...prior,market.price];
}
function Sparkline({values}:{values:number[]}) {
  if(values.length<3)return null;
  const high=Math.max(...values),low=Math.min(...values);
  const points=values.map((v,i)=>[i*114/(values.length-1),high===low?18:3+30*(high-v)/(high-low)].join(',')).join(' ');
  return <svg className="quote-spark" viewBox="0 0 114 36" role="img" aria-label="TQQQ 近期走势"><title>TQQQ 近期走势</title><polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round"/></svg>;
}
export function Quote({ market, masked, error, refreshing, onAction, managed }: { managed?: boolean; market: Market | null; masked: boolean; error: string; refreshing: boolean; onAction: (action: string) => void }) {
  const values=useMemo(()=>quoteSeries(market),[market]);
  const last=values.at(-1),prev=values.at(-2);
  const change=last && prev ? (last/prev-1)*100 : null;
  const manual=market?.source==='Manual quote';
  return <section className="quote-strip" aria-label="TQQQ 行情">
    <div className="ticker"><strong>TQQQ</strong><small>{last && market
      ? (manual?'手动 ':market.source.startsWith('嘉信')?market.source+' ':'公开 ')+quoteTime.format(Date.parse(market.at)) : error?'暂无报价':'更新中…'}</small></div>
    <div className="quote-price num"><strong>{formatters(masked).usd(last)}</strong>
      {change!==null && <span className={tone(change,masked)}>{signed(change,masked,true)}</span>}
    </div>
    {!masked && <Sparkline values={values}/>}
    <div className="quote-tools">
      {!managed && <button type="button" className="icon-button" title="手动估值" aria-label="手动估值" data-action="manual-price" onClick={() => onAction('manual-price')}><Icon name="edit" size={17}/></button>}
      <button type="button" className="icon-button" title="刷新行情" aria-label="刷新行情" disabled={refreshing} data-action="market-refresh" onClick={() => onAction('market-refresh')}><Icon name="refresh" size={18}/></button>
    </div>
  </section>;
}

export function Positions({positions,masked,onInspect}:{positions:ReturnType<typeof value>['positions']; masked:boolean;onInspect?:(symbol:string)=>void}) {
  const {usd,qty}=formatters(masked);
  return <div className="holdings-table">
    <div className="position-row table-head"><span>证券 / 股数</span><span>均价</span><span>市值</span><span>浮动盈亏</span></div>
    {positions.filter(p=>p.shares>0).map(p=><div className="position-row num" key={p.symbol}>
      {onInspect&&!masked?<button type="button" className={css.symbol} data-inspect={'overview-'+p.symbol} aria-label={'打开 '+p.symbol+' 个股详情'} onClick={()=>onInspect(p.symbol)}>
        <strong>{p.symbol}</strong><small>{qty(p.shares)} 股</small>
      </button>:<div><strong>{p.symbol}</strong><small>{qty(p.shares)} 股</small></div>}
      <span>{usd(p.average)}</span><span>{usd(p.marketValue)}</span>
      <span className={tone(p.unrealized,masked)}>{signed(p.unrealized,masked)}<small>{signed(p.unrealized!==null && p.cost>0 ? p.unrealized/p.cost*100:null,masked,true)}</small></span>
    </div>)}
  </div>;
}
