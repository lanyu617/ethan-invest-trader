import {book,isCash,symbolOf,valuationCursor,valuationLedger,type Bar,type Entry,type Market} from '../portfolio';
import {regularHours} from '../ai/intraday';
import {isTradingDay,nextDay} from '../ai/market-session';
import {newYorkDay} from '../ai/market-clock.mjs';

type Source={account:string;at:number;entries:Entry[];daily:(symbol:string)=>Promise<Bar[]>;
  minutes:(symbol:string,from:number,to:number)=>Promise<Bar[]>};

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
  const queue=[...symbols];
  async function load(){
    while(queue.length){
      const symbol=queue.pop()!;
      const held=opening.positions.some(p=>p.symbol===symbol&&p.shares>0);
      const [daily,bars]=await Promise.all([
        held?source.daily(symbol).catch(()=>[]):[],
        through>start?source.minutes(symbol,start,through).catch(()=>[]):[],
      ]);
      const feed=empty();
      const prior=daily.find(c=>Date.parse(c.at)===base);
      if(prior)feed.marks.push({at:prior.at,price:prior.close});
      for(const b of bars){
        const t=Date.parse(b.at)+60000;
        if(t>start&&t<=through)feed.marks.push({at:new Date(cutoff(t)).toISOString(),price:b.close});
      }
      assets[symbol]=feed;
    }
  }
  await Promise.all(Array.from({length:Math.min(4,queue.length)},load));
  const {TQQQ,...other}=assets;
  const advance=valuationCursor(entries,{...(TQQQ??empty()),assets:other});
  const baseline=advance(null,base,base).total;
  const curve:{day:string;n:number|null;gapReason?:string}[]=[];
  const result={day,account,at,complete:through===end,curve,baselineMissing:baseline===null};
  if(baseline===null)return result;
  for(let time=start+60000;time<=through;time+=60000){
    // A fill at the next bar's opening boundary does not belong in this close.
    const point=advance(null,cutoff(time),cutoff(time));
    const n=point.total;
    curve.push({day:new Date(time).toISOString(),n:n===null?null:n-baseline,
      ...(n===null?{gapReason:'持仓分钟行情不完整'}:{})});
  }
  return result;
}
export type IntradayReturn=Awaited<ReturnType<typeof intradayReturn>>;
