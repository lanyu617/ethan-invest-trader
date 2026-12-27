import {hasPeriodOpening, tradeDay, type Entry} from '../portfolio';
import {capitalReturn, fundedRate, timeWeighted, type RateBasis, type Valuation} from './portfolio-returns';

// Use the last valuation before the requested window, even when deposits
// occur on its first day. An interior gap breaks TWR but not endpoint P&L.
export function windowReturn(points:Valuation[],entries:Entry[],days:number,basis:RateBasis) {
  const last=points.at(-1);
  if(!last || !days || !entries.length)return null;
  const boundary=new Date(Date.parse(last.day)-(days-1)*86400000).toISOString().slice(0,10);
  const index=points.findIndex(p=>p.day>=boundary);
  const opening=points[index-1];
  const selected=points.slice(index);
  const first=tradeDay(entries[0]);
  const valid=hasPeriodOpening(opening,boundary,first);
  const start=first>boundary?first:boundary;
  const origin=opening?.total??0;
  const amount=valid && last.total!==null?last.total-origin:null;
  const cost=(opening?.marketValue??0)+last.bought-(opening?.bought??0);
  const rate=amount===null?null:basis==='nav'?capitalReturn(opening,last):
    basis==='twr'?timeWeighted(selected,opening).at(-1)??null:
    basis==='xirr'?fundedRate(entries,start,last.day,last.totalAssets,opening,last.at):
    cost>0?amount/cost*100:null;
  const net=last.deposits-last.withdrawals-(opening?.deposits??0)+(opening?.withdrawals??0);
  const curve=selected.map(p=>({
    day:p.day,n:!valid||p.total===null?null:p.total-origin,
    gapReason:!valid?'缺少区间期初估值':p.gapReason,
  }));
  if(opening && valid)curve.unshift({day:opening.day,n:0,gapReason:undefined});
  return {start,end:last.day,amount,rate,net:valid?net:null,curve,valid};
}

// All contributions are net of trading fees. Account-only adjustments are
// separated from per-security dividends, including on the day of a full exit.
export function dayChanges(points:Valuation[],entries:Entry[]){
  const end=points.at(-1),prev=points.at(-2);
  if(!end||!entries.length||end.total===null||!hasPeriodOpening(prev,end.day,tradeDay(entries[0])))return null;
  const prior=new Map(prev?.positions.map(p=>[p.symbol,p]));
  const rows=end.positions.flatMap(p=>{
    const before=prior.get(p.symbol);
    if(!p.shares&&!before?.shares&&p.bought===(before?.bought??0)&&p.dividends===(before?.dividends??0))return [];
    return [{symbol:p.symbol,pnl:p.total!-(before?.total??0),fees:p.fees-(before?.fees??0)}];
  }).sort((a,b)=>Math.abs(b.pnl)-Math.abs(a.pnl));
  const pnl=end.total-(prev?.total??0);
  const neutral=pnl-rows.reduce((n,r)=>n+r.pnl,0);
  const deposits=end.deposits-(prev?.deposits??0), withdrawals=end.withdrawals-(prev?.withdrawals??0);
  const change=end.totalAssets===null||prev?.totalAssets===null?null:end.totalAssets-(prev?.totalAssets??0);
  return {day:end.day,pnl,rows,neutral,fees:end.fees-(prev?.fees??0),deposits,withdrawals,change};
}
