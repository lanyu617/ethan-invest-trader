import { cloudSchwab } from './schwab';
import { earlyClose, marketTime, newYorkDay } from '../ai/market-clock.mjs';
import { isTradingDay } from '../ai/market-session';

/** Start of a completed regular-session minute, UTC. Gaps are never filled. */
export interface PaperBar { at:string; open:number; high:number; low:number; close:number; volume?:number }

interface Chart {
  chart?: { error?:unknown; result?:{
    meta?:{symbol?:string;currency?:string;dataGranularity?:string;regularMarketTime?:number};
    timestamp?:number[];
    indicators?:{quote?:Partial<Record<'open'|'high'|'low'|'close',number[]>>[]};
    events?:{splits?:Record<string,{date:number;numerator:number;denominator:number}>};
  }[] };
}

const minute=60_000;

function session(day:string,now:number) {
  if(!Number.isFinite(now) || !isTradingDay(day)) return null;
  const start=Date.parse(marketTime(day,9,30));
  const end=Math.min(now,Date.parse(marketTime(day,earlyClose(day)?13:16)));
  return end>=start+minute ? {start,end} : null;
}

export function parsePaperBars(data:unknown,day:string,now:number):PaperBar[] {
  const hours=session(day,now);
  if(!hours) return [];
  const chart=(data as Chart|null)?.chart;
  const result=chart?.result?.[0], meta=result?.meta, quote=result?.indicators?.quote?.[0];
  if(chart?.error || meta?.symbol!=='TQQQ' || meta.currency!=='USD' || meta.dataGranularity!=='1m' ||
    !Number.isSafeInteger(meta.regularMarketTime) || !Array.isArray(result?.timestamp) || !quote ||
    ![quote.open,quote.high,quote.low,quote.close].every(Array.isArray)) throw Error('Invalid TQQQ minute chart');

  // Yahoo history is split-adjusted. Match the contemporaneous prices used by
  // server/market.mjs and the orders on that day, including previous-day replay.
  let factor=1;
  const seen=new Set<string>();
  for(const split of Object.values(result.events?.splits??{})) {
    if(!Number.isSafeInteger(split?.date) || split.date<=0 || !Number.isFinite(split.numerator) ||
       !Number.isFinite(split.denominator) || split.numerator<=0 || split.denominator<=0) throw Error('Invalid split');
    if(split.date*1000>now) continue;
    const effective=newYorkDay(split.date*1000);
    if(effective<=day) continue;
    if(seen.has(effective)) throw Error('Duplicate split');
    seen.add(effective);
    factor*=split.numerator/split.denominator;
  }

  // A trailing quote stamped at the bell isn't another minute. A delayed
  // feed can also contain a still-forming candle long after our local cutoff.
  const end=Math.min(hours.end,meta.regularMarketTime!*1000);
  const bars=new Map<number,PaperBar|null>();
  for(const [i,seconds] of result.timestamp.entries()) {
    const t=seconds*1000;
    if(!Number.isSafeInteger(seconds) || t%minute || t<hours.start || t+minute>end) continue;
    // Strip floating-point noise around a limit without discarding sub-cent trades.
    const price=(value:unknown)=>typeof value==='number'?Math.round(value*factor*10000)/10000:NaN;
    const open=price(quote.open?.[i]), high=price(quote.high?.[i]);
    const low=price(quote.low?.[i]), close=price(quote.close?.[i]);
    if(![open,high,low,close].every(Number.isFinite) || low<=0 || low>Math.min(open,close) || high<Math.max(open,close)) continue;
    if(bars.has(t)) {
      const prior=bars.get(t);
      if(prior && (prior.open!==open || prior.high!==high || prior.low!==low || prior.close!==close)) bars.set(t,null);
      continue;
    }
    bars.set(t,{at:new Date(t).toISOString(),open,high,low,close});
  }
  return [...bars.values()].filter((bar):bar is PaperBar=>!!bar).sort((a,b)=>a.at.localeCompare(b.at));
}

export async function fetchPaperBars(day:string,now:number,from?:number):Promise<PaperBar[]> {
  const hours=session(day,now);
  if(!hours) return [];
  if(process.env.SUPABASE_URL || process.env.NODE_ENV==='production') {
    const start=Math.max(hours.start,from??hours.start);
    if(hours.end-start<minute) return [];
    const api=await cloudSchwab().markets();
    return api.minutes('TQQQ',start,hours.end);
  }
  // Local fixtures only. Query through now so later splits are present when repairing an earlier day.
  const params=new URLSearchParams({interval:'1m',period1:String(hours.start/1000),period2:String(Math.floor(now/1000)),
    events:'splits',includePrePost:'false'});
  let best:PaperBar[]|undefined;
  for(const host of ['query1.finance.yahoo.com','query2.finance.yahoo.com']) {
    try {
      const response=await fetch('https://'+host+'/v8/finance/chart/TQQQ?'+params,{
        cache:'no-store',redirect:'error',headers:{'User-Agent':'Mozilla/5.0'},signal:AbortSignal.timeout(4500)
      });
      if(!response.ok) continue;
      const bars=parsePaperBars(await response.json(),day,now);
      if(bars.length===Math.floor((hours.end-hours.start)/minute)) return bars;
      if(!best || bars.length>best.length) best=bars;
    } catch { /* Try the other host without synthesizing missing trades. */ }
  }
  if(best) return best;
  throw Error('TQQQ 分钟行情暂不可用');
}
