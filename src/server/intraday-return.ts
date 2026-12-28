import {book,isCash,symbolOf,valuationCursor,valuationLedger,type Bar,type Entry,type Market} from '../portfolio';
import {regularHours} from '../ai/intraday';
import {isTradingDay,nextDay} from '../ai/market-session';
import {newYorkDay} from '../ai/market-clock.mjs';

type Source={account:string;at:number;entries:Entry[];daily:(symbol:string)=>Promise<Bar[]>;
  minutes:(symbol:string,from:number,to:number,interval?:1|5)=>Promise<Bar[]>};
type Point={day:string;n:number|null;gapReason?:string};
const minute=60_000, five=5*minute;

async function batches(symbols:Iterable<string>,read:(symbol:string)=>Promise<void>){
  const queue=[...symbols];
  async function worker(){
    while(queue.length)await read(queue.pop()!);
  }
  await Promise.all(Array.from({length:Math.min(4,queue.length)},worker));
}

function previous(day:string){
  do{day=nextDay(day,-1);}while(!isTradingDay(day));
  return day;
}
export async function intradayReturn(source:Source,now=Date.now()){
  const {at,account}=source;
  const entries=valuationLedger(source.entries);
  const today=newYorkDay(now);
  const day=isTradingDay(today)&&now>=regularHours(today).start?today:previous(today);
  const {start,end}=regularHours(day);
  const through=Math.min(end,Math.floor(now/60000)*60000);
  const cutoff=(time:number)=>time===end?time:time-1;
  const base=regularHours(previous(day)).end;
  const opening=book(entries,null,base);
  const symbols=new Set(opening.positions.filter(p=>p.shares>0).map(p=>p.symbol));
  for(const e of entries){
    const t=Date.parse(e.at);
    if(!isCash(e.kind)&&e.kind!=='income'&&t>base&&t<=through)symbols.add(symbolOf(e));
  }
  // Use only symbols in this reconciled snapshot. Never accept a symbol,
  // account, historical range or position size from a client query.
  const assets:Record<string,Market>={};
  const empty=():Market=>({price:0,at:'',source:'Schwab',splits:[],marks:[]});
  const fiveThrough=start+Math.floor((through-start)/five)*five;
  await batches(symbols,async symbol=>{
    const held=opening.positions.some(p=>p.symbol===symbol&&p.shares>0);
    const [daily,bars]=await Promise.all([
      held?source.daily(symbol).catch(()=>[]):[],
      through>start?source.minutes(symbol,start,through,1).catch(()=>[]):[],
    ]);
    const feed=empty();
    const prior=daily.find(c=>Date.parse(c.at)===base);
    if(prior)feed.marks.push({at:prior.at,price:prior.close});
    for(const b of bars){
      const t=Date.parse(b.at)+minute;
      if(t>start&&t<=through)feed.marks.push({at:new Date(cutoff(t)).toISOString(),price:b.close});
    }
    assets[symbol]=feed;
  });
  function cursor(){
    const {TQQQ,...other}=assets;
    return valuationCursor(entries,{...(TQQQ??empty()),assets:other});
  }
  const advance=cursor();
  const baseline=advance(null,base,base).total;
  const curve:Point[]=[],fiveMinuteCurve:Point[]=[];
  const result={day,account,at,complete:through===end,curve,fiveMinuteCurve,baselineMissing:baseline===null};
  if(baseline===null)return result;
  const sparse=new Set<string>();
  for(let time=start+minute;time<=through;time+=minute){
    // A fill at the next bar's opening boundary does not belong in this close.
    const point=advance(null,cutoff(time),cutoff(time));
    const n=point.total;
    curve.push({day:new Date(time).toISOString(),n:n===null?null:n-baseline,
      ...(n===null?{gapReason:'持仓分钟行情不完整'}:{})});
    if(n===null && (time-start)%five===0){
      for(const p of point.positions)if(p.unrealized===null)sparse.add(p.symbol);
    }
  }
  if(fiveThrough===start)return result;
  // A five-minute candle can close on an earlier trade within its window.
  // It is valid only for the separate five-minute series. Never turn it into
  // a one-minute observation or carry a price across windows.
  await batches(sparse,async symbol=>{
    const bars=await source.minutes(symbol,start,fiveThrough,5).catch(()=>[]);
    const feed=assets[symbol];
    const marks=new Map(feed.marks.map(m=>[Date.parse(m.at),m]));
    for(const b of bars){
      const time=Date.parse(b.at)+five;
      if(time<=start || time>fiveThrough || (time-start)%five!==0 || !Number.isFinite(b.close) || b.close<=0)continue;
      const t=cutoff(time);
      if(!marks.has(t))marks.set(t,{at:new Date(t).toISOString(),price:b.close});
    }
    assets[symbol]={...feed,marks:[...marks.values()].sort((a,b)=>a.at.localeCompare(b.at))};
  });
  const coarse=cursor();
  for(let time=start+five;time<=fiveThrough;time+=five){
    const n=coarse(null,cutoff(time),cutoff(time)).total;
    fiveMinuteCurve.push({day:new Date(time).toISOString(),n:n===null?null:n-baseline,
      ...(n===null?{gapReason:'持仓五分钟行情不完整'}:{})});
  }
  return result;
}
export type IntradayReturn=Awaited<ReturnType<typeof intradayReturn>>;
