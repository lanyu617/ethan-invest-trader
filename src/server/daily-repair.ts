import { isTradingDay, nextDay } from '../ai/market-session';
import { previousMarketClose } from '../lib/market-pages';
import type { Bar } from '../portfolio';

// An account without a ledger has no known first holding date. Only check
// the observed history, up to the last completed US session.
function observedDays(rows:Bar[], now:number) {
  const days:string[]=[];
  const last=new Date(previousMarketClose(now)).toISOString().slice(0,10);
  for(let d=rows[0]?.at.slice(0,10);d && d<=last;d=nextDay(d)){
    if(isTradingDay(d))days.push(d);
  }
  return days;
}

// At most one additional Schwab GET per symbol, and only on explicit repairs.
// Include neighbouring real closes to check for conflicting split adjustments.
export async function repairDaily(rows:Bar[], required:string[]|undefined,
  read:(first:string,last:string)=>Promise<Bar[]>, now=Date.now()) {
  const known=new Map(rows.map(bar=>[bar.at.slice(0,10),bar]));
  const missing=(required??observedDays(rows,now)).filter(day=>!known.has(day));
  if(!missing.length)return rows;
  let first=missing[0],last=missing.at(-1)!;
  for(const day of known.keys()){
    if(day<missing[0])first=day;
    if(day>last){last=day;break;}
  }
  const extra=await read(first,last).catch(()=>[]);
  const wanted=new Set(missing);
  let overlap=false;
  const recovered:Bar[]=[];
  for(const bar of extra){
    const day=bar.at.slice(0,10);
    const prior=known.get(day);
    if(prior){
      if(prior.close!==bar.close)return rows;
      overlap=true;
    } else if(wanted.has(day))recovered.push(bar);
  }
  if(!recovered.length || (rows.length && !overlap))return rows;
  return [...rows,...recovered].sort((a,b)=>a.at.localeCompare(b.at));
}
