import {observationSlot} from '../ai/derivative-clock';
import {derivativeKeys,type DerivativeKey,type DerivativeState,type DerivativeTick} from '../ai/derivative-types';
import {marketTime,newYorkDay} from '../ai/market-clock.mjs';
import {isTradingDay} from '../ai/market-session';
import type {Bar} from '../portfolio';

type Coverage={
  day:string;
  missingQuotes:{kind:DerivativeKey;slot:string}[];
  reference?:{slot:'09:32'|'10:00';price:number|null};
};

// An absent observation cannot tell us whether the contract was actually
// quoted. Only describe explicit nulls sampled while this leg was open.
function missingQuotes(detail:DerivativeState,bars:DerivativeTick[]) {
  const missing:Coverage['missingQuotes']=[];
  for(const kind of derivativeKeys){
    const account=detail[kind];
    if(!account.incomplete)continue;
    const opened=Date.parse(account.fills.find(f=>f.action==='open')?.at??account.position?.openedAt??'');
    if(!Number.isFinite(opened)||newYorkDay(opened)!==detail.day)continue;
    const exit=account.fills.find(f=>f.action==='close');
    const until=Date.parse(exit?.at??detail.asOf);
    if(!Number.isFinite(until)||newYorkDay(until)!==detail.day)continue;
    const slots=new Set<string>();
    for(const tick of bars){
      if(tick.day!==detail.day || tick[kind]!==null || !Number.isSafeInteger(tick.now))continue;
      if(tick.now<=opened || (exit?tick.now>=until:tick.now>until))continue;
      if(observationSlot(tick))slots.add(tick.slot);
    }
    for(const slot of slots)missing.push({kind,slot});
  }
  return missing.sort((a,b)=>a.slot.localeCompare(b.slot));
}

// A historical QQQ minute close is a display reference only. Never feed it
// back into the recorded signal, fills, contract marks or account balances.
export async function observationCoverage(detail:DerivativeState,bars:DerivativeTick[],
  load:(start:number,end:number)=>Promise<Bar[]>):Promise<Coverage>{
  const {day}=detail;
  if(!detail.closed || detail.waitingForOpen || !isTradingDay(day))return {day,missingQuotes:[]};
  const result:Coverage={day,missingQuotes:missingQuotes(detail,bars)};
  const slot=!detail.anchor?'09:32':!detail.signalAt?'10:00':null;
  if(!slot || !derivativeKeys.some(k=>detail[k].incomplete && detail[k].note.startsWith('缺少 '+slot+' QQQ 报价')))
    return result;
  const end=Date.parse(slot==='09:32'?marketTime(day,9,32):marketTime(day,10));
  const start=end-60000;
  result.reference={slot,price:null};
  try{
    const rows=(await load(start,end)).filter(bar=>Date.parse(bar.at)===start);
    const bar=rows[0];
    if(rows.length===1 && Number.isFinite(bar.close) && bar.close>0 && Number.isFinite(bar.volume) && bar.volume>0)
      result.reference.price=bar.close;
  }catch{
    // A failed lookup does not erase the evidence in the original ticks.
  }
  return result;
}
