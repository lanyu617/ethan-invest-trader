import { cloudSchwab } from './schwab';
import { marketTime } from '../ai/market-clock.mjs';
import { idleMinute, observationSlot, waitingForOpen } from '../ai/derivative-clock';
import { stepDerivatives } from '../ai/derivative-engine';
import { derivativeKeys } from '../ai/derivative-types';
import type {
  DerivativeAccount, DerivativeKey, DerivativePerformance, DerivativePoint,
  DerivativeState, DerivativeTick, PairedResults,
} from '../ai/derivative-types';
import { fetchFuture, fetchOption } from './derivative-market';
import { paperStore } from './performance';
import { INITIAL } from '../ai/paper-engine';

// Share the protected paper RPC, never the TQQQ ledger or revision number.
// The owner is a server-generated hex digest. A prefixed name cannot collide.
const namespace=(owner:string)=>paperStore('derivatives-v1:'+owner);
type Snapshot={revision:number;state:{latest:DerivativeState;ticks:DerivativeTick[];opposite?:DerivativeState}|null};
type History={points:DerivativePoint[];details:DerivativeState[]};
type Source={fallback?:typeof minuteReference;option:typeof fetchOption;future:typeof fetchFuture;now:()=>number};
type Input=Pick<DerivativeTick,'day'|'slot'|'qqq'|'minute'|'initialCash'|'reserve'>;

const balances=<T,>(fn:(key:DerivativeKey)=>T)=>({option:fn('option'),future:fn('future')});
function stored(detail:DerivativeState,bars:DerivativeTick[]) {
  const {day,closed}=detail;
  const values=<T,>(fn:(a:DerivativeAccount)=>T)=>balances(k=>fn(detail[k]));
  const point:DerivativePoint={day,closed,paired:detail.paired,equity:values(a=>a.equity),
    incomplete:values(a=>a.incomplete),trades:values(a=>a.fills.length),
    fees:values(a=>a.fills.reduce((sum,f)=>sum+f.fee,0))};
  return {day,detail,point,bars};
}

export function summarizeDerivatives({points,details}:History,initial=INITIAL):DerivativePerformance {
  const metrics=balances(key=>{
    let peak=initial,equity=initial,drawdownPct=0,trades=0,gaps=0;
    for(const p of points){
      if(p.incomplete[key]) gaps++;
      equity=p.equity[key];
      peak=Math.max(peak,equity);
      if(peak>0) drawdownPct=Math.min(drawdownPct,100*(equity/peak-1));
      trades+=p.trades[key];
    }
    return {equity,returnPct:initial>0?100*(equity/initial-1):0,drawdownPct,trades,gaps};
  });
  return {initial,points,details,metrics};
}

export async function derivativeHistory(owner:string,db=namespace(owner),initial=INITIAL) {
  return summarizeDerivatives(await db('history') as History,initial);
}
export async function derivativeDay(owner:string,day:string,db=namespace(owner)){
  return await db('detail',{day}) as {detail:DerivativeState;bars:DerivativeTick[]}|null;
}

export async function minuteReference(input:Input,now:number,
  load=async(start:number,end:number)=>(await cloudSchwab().markets()).minutes('QQQ',start,end)){
  if(!['09:32','10:00'].includes(input.slot)) return input.qqq;
  const open=Date.parse(marketTime(input.day,9,30));
  const stamp=Date.parse(input.qqq?.at??'');
  if(input.qqq && Number.isFinite(input.qqq.price) && input.qqq.price>0 && stamp>=open && stamp<=now && now-stamp<120000) return input.qqq;
  const end=Math.floor(now/60000)*60000;
  const start=Math.max(open,end-120000);
  const bars=await load(start,end).catch(()=>[]);
  const bar=bars.find(b=>Date.parse(b.at)===end-60000);
  if(!bar || !Number.isFinite(bar.close) || bar.close<=0 || bar.volume<=0) return null;
  return {price:bar.close,at:new Date(end-1).toISOString(),source:'minute' as const};
}

async function sample(input:Input,state:Snapshot['state'],source:Source):Promise<DerivativeTick>{
  const {day,slot,minute,initialCash,reserve}=input, prior=state?.latest;
  const now=source.now();
  const seed=!prior && initialCash!==undefined?{initialCash}:{};
  if(waitingForOpen(input,prior))
    return {day,slot,now,qqq:null,option:null,future:null,...(minute?{minute}:{}),...seed};
  const opening=!minute && prior?.day===day && slot==='10:30' && prior.direction && prior.signalAt;
  // Freeze contract selection at the direction signal. A delayed derivative
  // quote must not be selected using a newer underlying price.
  const spot=state?.ticks.find(t=>t.slot==='10:00')?.qqq?.price;
  const optionHeld=prior?.option.position?.quote;
  const other=state?.opposite?.day===day?state.opposite:undefined;
  const otherHeld=other?.option.position?.quote;
  const futureHeld=prior?.future.position?.quote??other?.future.position?.quote;
  const [option,future,oppositeOption]=await Promise.all([
    optionHeld?.kind==='option'
      ?source.option({day,now,right:optionHeld.right,spot:optionHeld.strike,held:optionHeld}).catch(()=>null)
      :opening && spot ?source.option({day,now,right:prior?.direction==='long'?'call':'put',spot}).catch(()=>null):null,
    futureHeld?.kind==='future'
      ?source.future({day,now,held:futureHeld}).catch(()=>null)
      :opening ?source.future({day,now}).catch(()=>null):null,
    otherHeld?.kind==='option'
      ?source.option({day,now,right:otherHeld.right,spot:otherHeld.strike,held:otherHeld}).catch(()=>null)
      :other && opening && spot
        ?source.option({day,now,right:other.direction==='long'?'call':'put',spot}).catch(()=>null):null,
  ]);
  const q=minute?null:source.fallback?await source.fallback(input,now):input.qqq;
  const qqq=q?{at:q.at,price:q.price,...(q.source==='minute'?{source:'minute' as const}:{})}:null;
  return {day,slot,now:source.now(),qqq,option,future,oppositeOption,...(minute?{minute}:{}),...seed,
    ...(!minute && slot==='10:30' && reserve!==undefined?{reserve}:{})};
}

// A same-day counterfactual uses the exact same initial balances and signal
// time. It never rolls into tomorrow or changes either account's equity.
function compareDay(latest:DerivativeState,tick:DerivativeTick,previous?:DerivativeState){
  if(!tick.minute && latest.slot==='10:00' && latest.direction &&
    derivativeKeys.every(k=>!latest[k].position && !latest[k].fills.length)){
    return {...latest,direction:latest.direction==='long'?'short' as const:'long' as const};
  }
  if(previous?.day!==latest.day) return undefined;
  const opposite=stepDerivatives(previous,{...tick,option:tick.oppositeOption??null});
  const paired:PairedResults={};
  for(const key of derivativeKeys){
    const net=(a:DerivativeAccount)=>!a.incomplete && a.fills[0]?.action==='open' && a.fills[1]?.action==='close'
      ?a.fills[1].pnl:null;
    const trend=net(latest[key]),reversal=net(opposite[key]);
    if(trend!==null && reversal!==null) paired[key]={trend,reversal};
  }
  latest.paired=paired;
  return opposite;
}

export async function recordDerivatives(owner:string,input:Input,db=namespace(owner),
  source:Source={fallback:minuteReference,option:fetchOption,future:fetchFuture,now:Date.now}){
  for(let attempt=0;attempt<3;attempt++){
    const {state,revision}=await db('read') as Snapshot;
    if(!state && !input.minute && input.initialCash===undefined && input.slot!=='09:32') return 'waiting';
    const prior=state?.latest;
    if(prior && (prior.day>input.day || prior.day===input.day && prior.slot>=input.slot)) return 'duplicate';
    if(input.minute){
      const opposite=state?.opposite?.day===input.day?state.opposite:undefined;
      const held=derivativeKeys.some(k=>prior?.[k].position || opposite?.[k].position);
      if(idleMinute({...input,now:source.now()},prior,held)) return 'idle';
    }
    const tick=await sample(input,state,source);
    if(!observationSlot(tick)) return 'stale';
    const latest=stepDerivatives(prior??null,tick);
    if(latest.day!==input.day || latest.slot!==input.slot) return 'stale';
    const opposite=compareDay(latest,tick,state?.opposite);
    const ticks=state && prior?.day===input.day?[...state.ticks,tick]:[tick];
    const days=[stored(latest,ticks)];
    if(state && prior && prior.day<input.day && !prior.closed) {
      // Keep the actual last observation. Never relabel it as a closing mark.
      const missed=(a:DerivativeAccount)=>({...a,incomplete:true,note:'收盘记录缺失'});
      days.unshift(stored({...prior,paired:{},option:missed(prior.option),future:missed(prior.future)},state.ticks));
    }
    if(await db('save',{revision,state:{latest,ticks,opposite},days})===true)
      return input.minute && derivativeKeys.some(k=>latest[k].incomplete)?'partial':'saved';
  }
  throw Error('Derivative checkpoint conflict');
}
