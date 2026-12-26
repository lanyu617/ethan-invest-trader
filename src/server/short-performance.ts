import { stepShort, type Book, type Session, type Tick, type ShortHistory, type ShortPoint } from '../ai/intraday-paper';
import { idleMinute, observationSlot, waitingForOpen } from '../ai/derivative-clock';
import { paperStore } from './performance';
import { cloudSchwab } from './schwab';

const ledger=(owner:string)=>paperStore('intraday-v1:'+owner);
export async function shortHistory(owner:string,db=ledger(owner)) {
  return await db('history') as ShortHistory;
}
async function sample(previous:Session|null,slot:string,minute=false){
  const signal=previous?.option.holding?.signal??(!minute && slot==='10:30'?previous?.option.signal:null);
  const screen=!minute && slot<='10:30';
  const stock=previous?.stock.holding?.signal.symbol;
  if(!screen && !stock && !signal?.expiry) return {};
  const api=await cloudSchwab().markets();
  const quotes:Record<string,Book>={};
  await Promise.all([
    (screen || stock) && api.screen(screen?undefined:stock).then(rows=>Object.assign(quotes,rows)).catch(()=>null),
    signal?.expiry && api.contract(signal.symbol,signal.expiry).then(q=>{
      if(q) quotes[signal.symbol]={bid:q.bid,ask:q.ask,at:Date.parse(q.at)};
    }).catch(()=>null)
  ]);
  return quotes;
}
export async function recordShort(owner:string,input:Omit<Tick,'quotes'|'now'>,db=ledger(owner),
  source={sample,now:Date.now}){
  const {day,slot,minute,initialCash,reserve}=input;
  for(let attempt=0;attempt<3;attempt++){
    const {state,revision}=await db('read') as {state:{latest:Session;ticks:Tick[]}|null;revision:number};
    const prior=state?.latest??null;
    if(prior && (prior.day>day || prior.day===day && prior.slot>=slot)) return 'duplicate';
    const held=!!prior?.stock.holding || !!prior?.option.holding;
    if(minute && idleMinute({...input,now:source.now()},prior,held)) return 'idle';
    const quotes=waitingForOpen(input,prior)?{}:await source.sample(prior,slot,minute).catch(()=>({}));
    const tick:Tick={day,slot,quotes,now:source.now(),...(minute?{minute}:{}),
      ...(!prior && initialCash!==undefined?{initialCash}:{}),...(!minute && slot==='10:30' && reserve!==undefined?{reserve}:{})};
    const latest=stepShort(prior,tick);
    if(!latest) return 'stale';
    const ticks=state && prior?.day===day?[...state.ticks,tick]:[tick];
    const {stock,option}=latest;
    const fees=(a:typeof stock)=>a.fills.reduce((n,f)=>n+f.fee,0);
    const point:ShortPoint={day,equity:{stock:stock.equity,option:option.equity},
      trades:{stock:stock.fills.length,option:option.fills.length},fees:{stock:fees(stock),option:fees(option)},
      gaps:{stock:stock.gap,option:option.gap},closed:!!observationSlot(tick)?.close};
    const ok=await db('save',{revision,state:{latest,ticks},days:[{day,point,detail:latest,bars:ticks}]});
    if(ok===true) return stock.gap||option.gap?'partial':'saved';
  }
  return 'conflict';
}
