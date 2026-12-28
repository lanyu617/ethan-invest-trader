import { universe, type Book } from '../ai/intraday-paper';
import { newYorkDay } from '../ai/market-clock.mjs';
import { isTradingDay } from '../ai/market-session';
import { regularHours } from '../ai/intraday';
import { validSymbol, type Bar } from '../portfolio';

type Get=(path:'pricehistory'|'quotes',params:Record<string,string>)=>Promise<unknown>;
type Quote={bidPrice:number;askPrice:number;quoteTime:number;securityStatus?:string};
const trading=(q?:Quote)=>!!q && (q.securityStatus===undefined || /^normal$/i.test(q.securityStatus));

export function readMarkets(get:Get) {
  async function minutes(symbol:string,start:number,end:number):Promise<Bar[]> {
    if(!['TQQQ','QQQ'].includes(symbol)) throw Error('Invalid range');
    return holdingMinutes(symbol,start,end);
  }
  async function holdingMinutes(symbol:string,start:number,end:number,interval:1|5=1):Promise<Bar[]> {
    const step=interval*60000;
    if(!validSymbol(symbol)||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>=end) throw Error('Invalid range');
    const data=await get('pricehistory',{symbol,periodType:'day',frequencyType:'minute',frequency:String(interval),
      startDate:String(start),endDate:String(end),needExtendedHoursData:'false'}) as {symbol:string;candles:({datetime:number}&Omit<Bar,'at'>)[]};
    if(data.symbol!==symbol||!Array.isArray(data.candles)) throw Error('Missing minutes');
    const byTime=new Map<number,Bar|null>();
    const sessions=new Map<string,ReturnType<typeof regularHours>>();
    for(const c of data.candles) {
      const {datetime:t,open,high,low,close,volume}=c;
      if(!Number.isSafeInteger(t)||t%step||t<start||t+step>end||t+step>Date.now()) continue;
      const day=newYorkDay(t);
      if(!sessions.has(day)){
        if(!isTradingDay(day)) continue;
        sessions.set(day,regularHours(day));
      }
      const hours=sessions.get(day)!;
      if(t<hours.start||t+step>hours.end) continue;
      if(![open,high,low,close,volume].every(Number.isFinite)||low<=0||low>Math.min(open,close)||high<Math.max(open,close)||volume<0) continue;
      const bar={at:new Date(t).toISOString(),open,high,low,close,volume};
      if(byTime.has(t)&&JSON.stringify(byTime.get(t))!==JSON.stringify(bar)) byTime.set(t,null);
      else byTime.set(t,bar);
    }
    return [...byTime.values()].filter((v):v is Bar=>!!v).sort((a,b)=>a.at.localeCompare(b.at));
  }
  async function screen(held?:string){
    const symbols=held===undefined?universe:universe.filter(symbol=>symbol===held);
    const result:Record<string,Book>={};
    if(!symbols.length) return result;
    const rows=await get('quotes',{symbols:symbols.join(','),fields:'quote'}) as Record<string,{
      symbol:string;realtime:boolean;assetMainType:string;quote?:Quote
    }>;
    for(const symbol of symbols){
      const row=rows[symbol];
      if(row?.realtime!==true || row.symbol!==symbol || row.assetMainType!=='EQUITY' || !row.quote || !trading(row.quote)) continue;
      const {bidPrice:bid,askPrice:ask,quoteTime:at}=row.quote;
      if(Number.isSafeInteger(at) && Number.isFinite(bid) && Number.isFinite(ask) && bid>0 && ask>=bid) result[symbol]={bid,ask,at};
    }
    return result;
  }
  async function contract(symbol:string,expiry:string) {
    const option=/^(QQQ|SPY)\d{6}[CP]\d{8}$/.test(symbol);
    if(!option && !/^MNQ[HMUZ]\d{2}\.CME$/.test(symbol)) return null;
    const key=option?symbol.slice(0,3)+'   '+symbol.slice(3):'/'+symbol.slice(0,-4);
    type Item={symbol:string;assetMainType:string;realtime:boolean;quote:Quote & {lastPrice:number;tradeTime:number};reference:Record<string,unknown>};
    const result=await get('quotes',{symbols:key}) as Record<string,Item>;
    const item=result[key];
    if(item?.realtime!==true || item.symbol!==key || item.assetMainType!==(option?'OPTION':'FUTURE') || !trading(item.quote)) return null;
    const ref=item.reference;
    if(!ref) return null;
    if(option?(ref.multiplier!==100 || ref.contractType!==symbol[9] || ref.nonStandard===true ||
      ref.expirationYear!==Number(expiry.slice(0,4)) || ref.expirationMonth!==Number(expiry.slice(5,7)) || ref.expirationDay!==Number(expiry.slice(8))):
      (typeof ref.futureExpirationDate!=='number'||newYorkDay(ref.futureExpirationDate)!==expiry)) return null;
    const {quoteTime:t,bidPrice:bid,askPrice:ask,lastPrice:price,tradeTime}=item.quote;
    if(!Number.isSafeInteger(t)||t<1e12||t>Date.now()+1000||!(bid>0&&ask>=bid)||!Number.isFinite(bid)||!Number.isFinite(ask)) return null;
    if(!option && (![bid,ask,price].every(p=>p>0&&Number.isSafeInteger(p*4))||!Number.isSafeInteger(tradeTime)||Math.abs(t-tradeTime)>120000)) return null;
    return {at:new Date(t).toISOString(),bid,ask,price};
  }
  return {minutes,holdingMinutes,contract,screen};
}
