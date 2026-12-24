import { cloudSchwab } from './schwab';
import type { FutureQuote, OptionQuote } from '../ai/derivative-types';
import { earlyClose, marketTime } from '../ai/market-clock.mjs';
import { isTradingDay, nextDay } from '../ai/market-session';

type Sample = { day:string; now:number };
type OptionInput = Sample & { right:OptionQuote['right']; spot:number; held?:OptionQuote };
type FutureInput = Sample & { held?:FutureQuote };
type Contract = { symbol:string; expiry:string };
type Chart = {
  chart?:{error?:unknown; result?:{meta?:{
    symbol?:string; exchangeName?:string; instrumentType?:string; currency?:string;
    regularMarketTime?:number; regularMarketPrice?:number;
  }}[]};
};

// Contract selection is fixed before any quotes are requested. A stale or
// missing trade must not silently substitute a different strike or maturity.
function optionContract({day,spot,right,held}:OptionInput) {
  if(right!=='call' && right!=='put') return null;
  const strike=held?.strike??Math.round(spot);
  if(!Number.isSafeInteger(strike) || strike<1 || strike>99999) return null;
  let expiry=held?.expiry??nextDay(day);
  if(!held) {
    const last=nextDay(day,4);
    while(expiry<=last && !isTradingDay(expiry)) expiry=nextDay(expiry);
    if(expiry>last) return null;
  }
  if(!isTradingDay(expiry) || expiry<day) return null;
  const code=expiry.slice(2).replaceAll('-','')+(right==='call'?'C':'P');
  const symbol='QQQ'+code+String(strike*1000).padStart(8,'0');
  if(held && (held.right!==right || held.symbol!==symbol)) return null;
  return {symbol,right,strike,expiry};
}

// CME equity index futures expire at the open of the third Friday of a
// quarterly month, moved back on market holidays. Keep a held month fixed.
function futureContract({day,held}:FutureInput):Contract|null {
  const year=Number(day.slice(0,4));
  for(let i=0;i<5;i++){
    const month=2+3*i;
    const first=new Date(Date.UTC(year,month,1));
    const thirdFriday=15+(5-first.getUTCDay()+7)%7;
    let expiry=new Date(Date.UTC(year,month,thirdFriday)).toISOString().slice(0,10);
    while(!isTradingDay(expiry)) expiry=nextDay(expiry,-1);
    if(held ? expiry!==held.expiry || expiry<=day : expiry<=nextDay(day,7)) continue;
    const symbol='MNQ'+'HMUZ'[i%4]+expiry.slice(2,4)+'.CME';
    return held && held.symbol!==symbol ? null : {symbol,expiry};
  }
  return null;
}

// Yahoo's per-contract chart reports the last trade, not the bid or ask.
// Use its source clock even when the request returns a newer HTTP timestamp.
async function lastTrade({day,now}:Sample,symbol:string,kind:'OPTION'|'FUTURE') {
  const open=Date.parse(marketTime(day,9,30));
  const close=Date.parse(marketTime(day,earlyClose(day)?13:16));
  if(!Number.isFinite(now) || now<open || now>=close+20*60000) return null;
  const option=kind==='OPTION';
  for(const host of ['query1.finance.yahoo.com','query2.finance.yahoo.com']) {
    try {
      const response=await fetch('https://'+host+'/v8/finance/chart/'+symbol+'?interval=1m&range=1d',{
        cache:'no-store',redirect:'error',headers:{'User-Agent':'Mozilla/5.0'},signal:AbortSignal.timeout(3500)
      });
      if(!response.ok) continue;
      const chart=(await response.json() as Chart|null)?.chart;
      const meta=chart?.result?.[0]?.meta;
      if(chart?.error || meta?.symbol!==symbol || meta.instrumentType!==kind ||
        meta.exchangeName!==(option?'OPR':'CME') || meta.currency!=='USD') continue;
      const {regularMarketTime:seconds,regularMarketPrice:value}=meta;
      if(typeof seconds!=='number' || !Number.isSafeInteger(seconds) ||
        typeof value!=='number' || !Number.isFinite(value) || value<=0) continue;
      const time=seconds*1000;
      if(time<open || time>close || time>now || now-time>=20*60000) continue;
      if(!option && !Number.isSafeInteger(value*4)) continue;
      const price=option?Math.round(value*100)/100:value;
      if(price>0) return {at:new Date(time).toISOString(),price};
    } catch { /* No synthetic proxy or stale fallback when both feeds fail. */ }
  }
  return null;
}

async function book(input:Sample,contract:Contract) {
  const api=await cloudSchwab().markets();
  for(let i=0;i<2;i++){
    if(i) await new Promise(resolve=>setTimeout(resolve,350));
    const q=await api.contract(contract.symbol,contract.expiry).catch(()=>null);
    if(!q) continue;
    const stamp=Date.parse(q.at),now=Date.now();
    if(stamp>=Date.parse(marketTime(input.day,9,30)) && stamp<=Date.parse(marketTime(input.day,earlyClose(input.day)?13:16))
      &&stamp<=now && now-stamp<=120000) return q;
  }
  return null;
}

export async function fetchOption(input:OptionInput):Promise<OptionQuote|null> {
  if(!isTradingDay(input.day)) return null;
  const contract=optionContract(input);
  if(!contract) return null;
  if(process.env.SUPABASE_URL || process.env.NODE_ENV==='production') {
    const q=await book(input,contract);
    return q?{kind:'option',...contract,at:q.at,bid:q.bid,ask:q.ask}:null;
  }
  const trade=await lastTrade(input,contract.symbol,'OPTION');
  return trade?{kind:'option',...contract,at:trade.at,last:trade.price}:null;
}

export async function fetchFuture(input:FutureInput):Promise<FutureQuote|null> {
  if(!isTradingDay(input.day)) return null;
  const contract=futureContract(input);
  if(!contract) return null;
  if(process.env.SUPABASE_URL || process.env.NODE_ENV==='production') {
    const q=await book(input,contract);
    return q?{kind:'future',...contract,...q}:null;
  }
  const trade=await lastTrade(input,contract.symbol,'FUTURE');
  return trade?{kind:'future',...contract,...trade}:null;
}
