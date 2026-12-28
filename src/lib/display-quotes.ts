import type {Market} from '../portfolio';
import type {Prices} from './broker-portfolio';

// A display quote intentionally lacks the realtime flag and cannot be used
// as a live quote by the portfolio, price alerts or the trading plan.
type SavedQuote={price:number;at:string;source:'嘉信上次报价'|'嘉信延迟报价'|'嘉信收盘价'};
export type QuoteHistory={scope:string;rows:Record<string,SavedQuote>};
const time=(q?:{price:number;at:string},now=Date.now())=>{
  if(!q || !Number.isFinite(q.price) || q.price<=0)return 0;
  const stamp=Date.parse(q.at);
  return stamp>=1e12 && stamp<=now+60_000 ? stamp : 0;
};

export function rememberQuotes(previous:QuoteHistory|undefined,scope:string|undefined,
  symbols:string[],prices:Prices,now=Date.now()):QuoteHistory|undefined {
  if(!scope)return undefined;
  const known=previous?.scope===scope?previous.rows:{};
  const rows:QuoteHistory['rows']={};
  for(const symbol of symbols){
    const old=known[symbol],tick=prices[symbol];
    const at=time(tick,now);
    if(at && at>=time(old,now)){
      rows[symbol]={price:tick.price,at:tick.at,source:tick.realtime?'嘉信上次报价':'嘉信延迟报价'};
    }else if(time(old,now))rows[symbol]=old;
  }
  return {scope,rows};
}

// Never synthesize a tick using the previous close. Keep a dated, separately
// labelled observation for the watchlist if the latest batch omitted a symbol.
export function displayQuote(symbol:string,current:Prices[string]|undefined,known:SavedQuote|undefined,
  history:Market|null|undefined,now=Date.now()){
  const series=symbol==='TQQQ'?history:history?.assets?.[symbol];
  let saved=time(known,now)?known:undefined;
  if(series?.dailySource==='Schwab' && series.source.startsWith('嘉信')){
    if(series.source!=='嘉信历史收盘' && time(series,now)>time(saved,now)){
      saved={price:series.price,at:series.at,source:series.source==='嘉信延迟'?'嘉信延迟报价':'嘉信上次报价'};
    }
    const last=series.marks.at(-1);
    if(last && time(last,now) && time(last,now)>=time(saved,now)){
      saved={price:last.price,at:last.at,source:'嘉信收盘价'};
    }
  }
  return current && time(current,now) && time(current,now)>=time(saved,now)?current:saved;
}
