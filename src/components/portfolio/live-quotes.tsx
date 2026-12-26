import { withQuote, type Prices } from '../../lib/broker-portfolio';
import { formatters } from '../../lib/format';
import { signed, tone } from './shared';

export function LiveQuotes({ prices, masked, failed, streaming }: { streaming?:boolean; prices: Prices; masked: boolean; failed: boolean }) {
  const { usd, qty } = formatters(masked);
  if (failed) return <p className="notice">嘉信报价暂不可用，请核对上次报价时间。</p>;
  if (!prices.TQQQ) return null;
  return <section className="broker-quotes" aria-label="嘉信行情">
    <div className="between"><strong>市场行情</strong><small>{streaming?'嘉信 · 推送中':'盘中每 15 秒刷新'}</small></div>
    <div className="quote-columns"><span>证券</span><span>最新价</span><span>涨跌幅</span></div>
    {Object.entries(prices).map(([symbol, q]) => {
      const change = q.close && q.close > 0 ? (q.price / q.close - 1) * 100 : null;
      const source=withQuote(null,q)?.source;
      return <details key={symbol} name="quote-symbol">
        <summary>
          <span>{symbol}{source!=='嘉信实时' && <em>{!q.realtime?'延迟':source==='嘉信旧报价'?'旧报价':'盘外'}</em>}</span><strong>{usd(q.price)}</strong>
          <span className={tone(change, masked)}>{signed(change,masked,true)}</span>
        </summary>
        <small>{source} · {new Date(q.at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})}</small>
        <small>买 {usd(q.bid)} · 卖 {usd(q.ask)} · 成交量 {q.volume == null ? '—' : qty(q.volume)}</small>
      </details>;
    })}
  </section>;
}
