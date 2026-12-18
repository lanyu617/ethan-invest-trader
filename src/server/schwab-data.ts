import { newYorkDay } from '../ai/market-clock.mjs';
import { isTradingDay } from '../ai/market-session';
import { regularHours } from '../ai/intraday';
import type { Bar } from '../portfolio';

type Get=(path:'pricehistory'|'quotes',params:Record<string,string>)=>Promise<unknown>;

export function readMarkets(get:Get) {
  async function minutes(symbol:string,start:number,end:number):Promise<Bar[]> {
    if(!['TQQQ','QQQ'].includes(symbol)||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>=end) throw Error('Invalid range');
    const data=await get('pricehistory',{symbol,periodType:'day',frequencyType:'minute',frequency:'1',
      startDate:String(start),endDate:String(end),needExtendedHoursData:'false'}) as {symbol:string;candles:({datetime:number}&Omit<Bar,'at'>)[]};
    if(data.symbol!==symbol||!Array.isArray(data.candles)) throw Error('Missing minutes');
    const byTime=new Map<number,Bar|null>();
    const sessions=new Map<string,ReturnType<typeof regularHours>>();
    for(const c of data.candles) {
      const {datetime:t,open,high,low,close,volume}=c;
      if(!Number.isSafeInteger(t)||t%60000||t<start||t+60000>end||t+60000>Date.now()) continue;
      const day=newYorkDay(t);
      if(!sessions.has(day)){
        if(!isTradingDay(day)) continue;
        sessions.set(day,regularHours(day));
      }
      const hours=sessions.get(day)!;
      if(t<hours.start||t+60000>hours.end) continue;
      if(![open,high,low,close,volume].every(Number.isFinite)||low<=0||low>Math.min(open,close)||high<Math.max(open,close)||volume<0) continue;
      const bar={at:new Date(t).toISOString(),open,high,low,close,volume};
      if(byTime.has(t)&&JSON.stringify(byTime.get(t))!==JSON.stringify(bar)) byTime.set(t,null);
      else byTime.set(t,bar);
    }
    return [...byTime.values()].filter((v):v is Bar=>!!v).sort((a,b)=>a.at.localeCompare(b.at));
  }
  async function contract(symbol:string,expiry:string) {
    const option=/^QQQ\d{6}[CP]\d{8}$/.test(symbol);
    if(!option && !/^MNQ[HMUZ]\d{2}\.CME$/.test(symbol)) return null;
    const key=option?symbol.replace('QQQ','QQQ   '):'/'+symbol.slice(0,-4);
    type Item={symbol:string;assetMainType:string;realtime:boolean;quote:Record<string,number>;reference:Record<string,unknown>};
    const result=await get('quotes',{symbols:key}) as Record<string,Item>;
    const item=result[key];
    if(!item?.realtime || item.symbol!==key || item.assetMainType!==(option?'OPTION':'FUTURE')) return null;
    const ref=item.reference;
    if(option?(ref.multiplier!==100 || ref.contractType!==symbol[9] || ref.nonStandard===true ||
      ref.expirationYear!==Number(expiry.slice(0,4)) || ref.expirationMonth!==Number(expiry.slice(5,7)) || ref.expirationDay!==Number(expiry.slice(8))):
      (typeof ref.futureExpirationDate!=='number'||newYorkDay(ref.futureExpirationDate)!==expiry)) return null;
    const {quoteTime:t,bidPrice:bid,askPrice:ask,lastPrice:price,tradeTime}=item.quote;
    if(!Number.isSafeInteger(t)||t<1e12||t>Date.now()+1000||!(bid>0&&ask>=bid)||!Number.isFinite(ask)) return null;
    if(!option && (![bid,ask,price].every(p=>p>0&&Number.isSafeInteger(p*4))||!Number.isSafeInteger(tradeTime)||Math.abs(t-tradeTime)>120000)) return null;
    return {at:new Date(t).toISOString(),bid,ask,price};
  }
  return {minutes,contract};
}
