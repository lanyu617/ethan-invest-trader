import type { Bar } from '../portfolio';
import { earlyClose, marketTime, newYorkDay } from './market-clock.mjs';
import { isTradingDay } from './market-session';

const minute=60000;
const round=(v:number)=>Math.round(v*10000)/10000;
const pct=(a:number,b:number)=>round((a/b-1)*100);
const sum=(xs:number[])=>xs.reduce((a,b)=>a+b,0);

export function regularHours(day:string) {
  return {start:Date.parse(marketTime(day,9,30)),end:Date.parse(marketTime(day,earlyClose(day)?13:16))};
}

// A timestamp marks the beginning of a bar. Reject gaps instead of inventing trades.
export function minuteSummary(bars:Bar[],now:number) {
  const day=newYorkDay(now);
  if(!isTradingDay(day)) return null;
  const {start,end}=regularHours(day);
  const count=Math.floor((Math.min(now,end)-start)/minute);
  if(count<1) return null;
  const days=new Map<string,Bar[]>();
  for(const bar of bars) {
    const d=newYorkDay(Date.parse(bar.at));
    if(!days.has(d)) days.set(d,[]);
    days.get(d)!.push(bar);
  }
  function prefix(d:string) {
    const first=regularHours(d).start;
    const rows=days.get(d)?.slice(0,count);
    return rows?.length===count && rows.every((r,i)=>Date.parse(r.at)===first+i*minute)?rows:null;
  }
  const rows=prefix(day);
  if(!rows) return null;
  const last=rows.at(-1)!, close=last.close;
  const volume=sum(rows.map(b=>b.volume));
  const prior=[...days.keys()].filter(d=>d<day && isTradingDay(d)).sort().reverse()
    .map(prefix).filter((r):r is Bar[]=>!!r).slice(0,5);
  const baseVolume=sum(prior.map(r=>sum(r.map(b=>b.volume))));
  const ranges:number[]=[];
  let gains=0,losses=0,peak=0,drawdown=0;
  for(const [i,b] of rows.entries()) {
    peak=Math.max(peak,b.close);
    drawdown=Math.min(drawdown,pct(b.close,peak));
    if(i>0 && i>=count-14){
      const prev=rows[i-1].close;
      gains+=Math.max(b.close-prev,0);
      losses+=Math.max(prev-b.close,0);
      ranges.push(Math.max(b.high,prev)-Math.min(b.low,prev));
    }
  }
  const vwap=volume?round(sum(rows.map(b=>b.volume*(b.high+b.low+b.close)/3))/volume):null;
  return {day,count,through:new Date(start+count*minute).toISOString(),close,vwap,
    vsVwapPct:vwap?pct(close,vwap):null,volume,volumeDays:prior.length,
    relativeVolume:prior.length>=3 && baseVolume?round(volume*prior.length/baseVolume):null,
    rsi14:count>=15 && gains+losses>0?round(100*gains/(gains+losses)):null,
    atr14:count>=15?round(sum(ranges)/14):null,maxCloseDrawdownPct:drawdown,
    opening15:count>=15?{high:Math.max(...rows.slice(0,15).map(b=>b.high)),low:Math.min(...rows.slice(0,15).map(b=>b.low))}:null,
    windows:[1,5,15,30].filter(n=>count>=n).map(minutes=>{
      const r=rows.slice(-minutes);
      return {minutes,open:r[0].open,high:Math.max(...r.map(b=>b.high)),low:Math.min(...r.map(b=>b.low)),close,
        volume:sum(r.map(b=>b.volume)),changePct:pct(close,r[0].open)};
    })};
}
export type Intraday=NonNullable<ReturnType<typeof minuteSummary>>;
export type IntradayReport=Record<string,Intraday|null>;
