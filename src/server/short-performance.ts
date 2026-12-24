import { stepShort, type Book, type Session, type Tick, type ShortHistory, type ShortPoint } from '../ai/intraday-paper';
import { alertSlot } from '../ai/market-alert';
import { paperStore } from './performance';
import { cloudSchwab } from './schwab';

const ledger=(owner:string)=>paperStore('intraday-v1:'+owner);
export async function shortHistory(owner:string) {
  return await ledger(owner)('history') as ShortHistory;
}
async function sample(previous:Session|null,slot:string){
  const signal=previous?.option.holding?.signal??(slot==='10:30'?previous?.option.signal:null);
  const api=await cloudSchwab().markets();
  const quotes:Record<string,Book>={};
  await Promise.all([
    (slot<='10:30'||previous?.stock.holding) && api.screen().then(rows=>Object.assign(quotes,rows)).catch(()=>null),
    signal?.expiry && api.contract(signal.symbol,signal.expiry).then(q=>{
      if(q) quotes[signal.symbol]={bid:q.bid,ask:q.ask,at:Date.parse(q.at)};
    }).catch(()=>null)
  ]);
  return quotes;
}
export async function recordShort(owner:string,input:Pick<Tick,'slot'|'day'>,db=ledger(owner),
  source={sample,now:Date.now}){
  const {state,revision}=await db('read') as {state:{latest:Session;ticks:Tick[]}|null;revision:number};
  const prior=state?.latest??null;
  if(prior && (prior.day>input.day || prior.day===input.day && prior.slot>=input.slot)) return 'duplicate';
  const quotes=await source.sample(prior,input.slot).catch(()=>({}));
  const tick={...input,quotes,now:source.now()};
  const latest=stepShort(prior,tick);
  if(!latest) return 'stale';
  const ticks=state && prior?.day===input.day?[...state.ticks,tick]:[tick];
  const {day,stock,option}=latest;
  const point:ShortPoint={day,equity:{stock:stock.equity,option:option.equity},
    gaps:{stock:stock.gap,option:option.gap},closed:!!alertSlot(tick.now)?.close};
  const ok=await db('save',{revision,state:{latest,ticks},days:[{day,point,detail:latest,bars:ticks}]});
  return ok===true?stock.gap||option.gap?'partial':'saved':'conflict';
}
