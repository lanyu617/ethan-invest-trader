import { withQuote, type Prices } from '../../lib/broker-portfolio';
import { formatters } from '../../lib/format';
import { signed, tone } from './shared';

export function LiveQuotes({ prices, masked, failed, streaming }: { streaming?:boolean; prices: Prices; masked: boolean; failed: boolean }) {
  const { usd, qty } = formatters(masked);
  if (failed) return <p className="notice">嘉信报价暂不可用，请核对上次报价时间。</p>;
  if (!prices.TQQQ) return null;
  return <section className="broker-quotes" aria-label="嘉信行情">
    <div className="between"><strong>嘉信行情</strong><small>{streaming?'行情推送已连接':'盘中每 15 秒刷新'}</small></div>
    {Object.entries(prices).map(([symbol, q]) => {
      const change = q.close && q.close > 0 ? (q.price / q.close - 1) * 100 : null;
      return <details key={symbol}>
        <summary>
          <span>{symbol}</span><strong>{usd(q.price)}</strong>
          <span className={tone(change, masked)}>{signed(change,masked,true)}</span>
        </summary>
        <small>{withQuote(null,q)?.source} · {new Date(q.at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})}</small>
        <small>买 {usd(q.bid)} · 卖 {usd(q.ask)} · 成交量 {q.volume == null ? '—' : qty(q.volume)}</small>
      </details>;
    })}
  </section>;
}
