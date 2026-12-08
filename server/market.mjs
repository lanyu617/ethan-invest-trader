import {HttpError} from './config.mjs';
const caches=new Map();
function nyDate(seconds){return new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(seconds*1000));}
function nyTime(day,hour){const probe=new Date(day+'T12:00:00Z');const zone=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',timeZoneName:'shortOffset'}).formatToParts(probe).find(p=>p.type==='timeZoneName').value;return new Date(day+'T'+String(hour).padStart(2,'0')+':00:00'+(zone==='GMT-4'?'-04:00':'-05:00')).toISOString();}
export function parseChart(data,symbol='TQQQ'){
 const r=data?.chart?.result?.[0];if(!r||r.meta?.symbol!==symbol||r.meta.currency!=='USD')throw Error('Invalid quote');
 if(r.meta.dataGranularity&&r.meta.dataGranularity!=='1d')throw Error('Expected daily price history');
 const price=r.meta.regularMarketPrice,stamp=r.meta.regularMarketTime;
 if(!Number.isFinite(price)||price<=0||!Number.isFinite(stamp))throw Error('Invalid quote');
 const splits=Object.values(r.events?.splits??{}).map(s=>({day:nyDate(s.date),at:nyTime(nyDate(s.date),0),ratio:Number(s.numerator)/Number(s.denominator)}));
 if(splits.some(s=>!Number.isFinite(s.ratio)||s.ratio<=0))throw Error('Invalid split');
 const period=r.meta.currentTradingPeriod?.regular;
 const session=Number.isFinite(period?.start)&&Number.isFinite(period?.end)&&period.end>period.start?{start:new Date(period.start*1000).toISOString(),end:new Date(period.end*1000).toISOString()}:undefined;
 const bars=[];
 const marks=(r.timestamp??[]).flatMap((t,i)=>{
   const q=r.indicators?.quote?.[0];const p=q?.close?.[i];const day=nyDate(t);
   // Use provider session end where available. Published 2026 early closes:
   // https://www.nasdaq.com/market-activity/stock-market-holiday-schedule
   const at=session&&nyDate(period.start)===day?session.end:nyTime(day,['2026-11-27','2026-12-24'].includes(day)?13:16);
   if(!Number.isFinite(p)||p<=0||Date.parse(at)>stamp*1000)return [];
   const factor=splits.filter(s=>s.day>day).reduce((n,s)=>n*s.ratio,1);
   const [open,high,low,volume]=[q.open?.[i],q.high?.[i],q.low?.[i],q.volume?.[i]];
   // Store contemporaneous prices/volume, matching ledger marks. Metrics reverse splits once.
   if([open,high,low].every(v=>Number.isFinite(v)&&v>0)&&Number.isFinite(volume)&&volume>=0&&low<=Math.min(open,p)&&high>=Math.max(open,p))bars.push({at,open:open*factor,high:high*factor,low:low*factor,close:p*factor,volume:volume/factor});
   return [{at,price:p*factor}];
 });
 return {price,at:new Date(stamp*1000).toISOString(),source:'Yahoo Finance · 公开行情，可能延迟',marks,bars,splits:splits.map(({at,ratio})=>({at,ratio})),session,fetchedAt:new Date().toISOString()};
}
export async function market({force=false,symbol='TQQQ'}={}){
 if(!/^[A-Z][A-Z0-9.-]{0,9}$/.test(symbol))throw new HttpError(400,'Invalid symbol');
 const cached=caches.get(symbol);if(!force&&cached&&Date.now()<cached.expires)return cached.value;
 // Yahoo silently converts range=max to monthly candles. Explicit bounds retain daily history.
 const query=new URLSearchParams({period1:'1265673600',period2:String(Math.floor(Date.now()/1000)),interval:'1d',events:'splits',includeAdjustedClose:'true'});
 for(const host of ['query1.finance.yahoo.com','query2.finance.yahoo.com']){try{const r=await fetch('https://'+host+'/v8/finance/chart/'+encodeURIComponent(symbol)+'?'+query,{cache:'no-store',headers:{'User-Agent':'Mozilla/5.0'},signal:AbortSignal.timeout(5500)});if(!r.ok)continue;const value=parseChart(await r.json(),symbol);caches.set(symbol,{value,expires:Date.now()+300000});return value;}catch{}}
 throw new HttpError(503,'行情暂不可用，可手动更新估值。');
}
