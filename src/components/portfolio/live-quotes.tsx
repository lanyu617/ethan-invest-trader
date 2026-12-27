import {withQuote, type Prices} from '../../lib/broker-portfolio';
import {formatters,beijingTime} from '../../lib/format';
import {signed,tone} from './shared';
import css from './live-quotes.module.css';

type Item={symbol:string;group:string};
type Props={streaming?:boolean;prices:Prices;masked:boolean;failed:boolean;watch?:Item[];expected?:string[];onAction?:(action:string)=>void};

export function LiveQuotes({prices,masked,failed,streaming,watch=[],expected=Object.keys(prices),onAction}:Props){
  const {usd,qty}=formatters(masked);
  const groups=new Map<string,string[]>();
  const seen=new Set<string>();
  for(const item of watch){
    const name=item.group||'我的自选';
    if(!groups.has(name))groups.set(name,[]);
    groups.get(name)!.push(item.symbol);
    seen.add(item.symbol);
  }
  const general=expected.filter(symbol=>!seen.has(symbol));
  const hasQuotes=Object.keys(prices).length>0;
  const row=(symbol:string)=>{
    const q=prices[symbol];
    if(!q)return <div key={symbol} className={css.missing}><b>{symbol}</b><span>暂无报价</span></div>;
    const change=q.close&&q.close>0?(q.price/q.close-1)*100:null;
    const source=withQuote(null,q)?.source;
    return <details key={symbol} name="quote-symbol">
      <summary>
        <span>{symbol}{source!=='嘉信实时' && <em>{!q.realtime?'延迟':source==='嘉信旧报价'?'旧报价':'盘外'}</em>}</span>
        <strong>{usd(q.price)}</strong><span className={tone(change,masked)}>{signed(change,masked,true)}</span>
      </summary>
      <small>{source} · {beijingTime(q.at)}</small>
      <small>买 {usd(q.bid)} · 卖 {usd(q.ask)} · 成交量 {q.volume==null?'—':qty(q.volume)}</small>
    </details>;
  };
  return <section className="broker-quotes" aria-label="嘉信行情">
    <div className="between"><strong>市场行情</strong>
      {onAction&&<button type="button" className="text-button" onClick={()=>onAction('manage-watch')}>管理自选</button>}
    </div>
    <small>{streaming?'嘉信推送 · 自选盘中每 15 秒刷新':'嘉信 · 盘中每 15 秒刷新'}</small>
    {failed&&!hasQuotes?<p className="notice">嘉信报价暂不可用，请核对上次报价时间。</p>:
      !hasQuotes&&!watch.length?<p className="section-note">等待嘉信行情…</p>:<>
      <div className="quote-columns"><span>证券</span><span>最新价</span><span>涨跌幅</span></div>
      {[...groups].map(([name,symbols])=><div key={name}><div className={css.group}>{name}</div>{symbols.map(row)}</div>)}
      {!!general.length&&!!watch.length&&<div className={css.group}>市场与持仓</div>}
      {general.map(row)}
    </>}
    {onAction&&<button type="button" className={css.history} onClick={()=>onAction('alert-history')}>查看提醒记录 ›</button>}
  </section>;
}
