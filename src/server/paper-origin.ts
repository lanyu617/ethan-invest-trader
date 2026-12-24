import { compactSeed, type PaperSeed } from '../ai/paper-engine';
import type { PaperHolding, PaperOrigin, PaperSatellite } from '../ai/performance-types';
import { earlyClose, marketTime, newYorkDay } from '../ai/market-clock.mjs';
import { confirmedSession, tradingSession } from '../ai/market-session';
import { freshState } from '../core';
import { accountRisk } from '../lib/account-risk';
import { brokerPortfolio, type Prices } from '../lib/broker-portfolio';
import { validSymbol } from '../portfolio';
import { paperStore } from './performance';
import { snapshotOwner } from './paper-storage';
import type { SchwabView } from './schwab';

export type OriginRecord={origin:PaperOrigin;seed:PaperSeed};
export const money=(value:number)=>Math.round(value*100)/100;

function mark(symbol:string,shares:number,prices:Prices,now:number):PaperHolding|null {
  const q=prices[symbol],at=Date.parse(q?.at),day=newYorkDay(now);
  if(!q?.realtime || !Number.isFinite(q.price) || q.price<=0 || !Number.isFinite(at) ||
    at<Date.parse(marketTime(day,9,30)) || at>Date.parse(marketTime(day,earlyClose(day)?13:16)) ||
    at>now || now-at>120000) return null;
  return {symbol,shares,price:q.price,at:q.at};
}

export function satelliteMark(other:PaperHolding[],prices:Prices,now:number):PaperSatellite|undefined {
  const positions:PaperHolding[]=[];
  let value=0;
  for(const {symbol,shares} of other){
    const p=mark(symbol,shares,prices,now);
    if(!p) return;
    positions.push(p);
    value+=p.shares*p.price;
  }
  return {positions,value:money(value)};
}

// Import reconciled positions once. No buying power, margin, pending broker
// orders, account identifiers or subsequent changes enter the paper ledger.
export function captureOrigin(view:SchwabView,prices:Prices,now:number):OriginRecord|null {
  if(!Number.isFinite(now) || !confirmedSession(tradingSession(now),now)) return null;
  const {account,reason}=brokerPortfolio(freshState(),view,now);
  const at=view.snapshot?.at;
  if(reason || !at || at>now || at<Date.parse(tradingSession(now).start) || now-at>120000 ||
    !account || account.cash===null || !Number.isFinite(account.cash) ||
    account.cash<0 || accountRisk(account).stops.length || account.positions.length>47) return null;
  const seen=new Set<string>();
  const other:PaperHolding[]=[];
  let shares=0;
  for(const {symbol,long,short} of account.positions){
    if(!validSymbol(symbol) || seen.has(symbol) || short!==0 || long===null || !Number.isFinite(long) || long<=0) return null;
    seen.add(symbol);
    if(symbol==='TQQQ') shares=long;
    else {
      const position=mark(symbol,long,prices,now);
      if(!position) return null;
      other.push(position);
    }
  }
  const q=mark('TQQQ',shares,prices,now);
  const cash=money(account.cash);
  if(!q || !Number.isSafeInteger(shares) || !(cash+shares*q.price>0)) return null;
  const basis={cash,shares,price:q.price,at:new Date(now).toISOString()};
  const entries=account.history.entries.filter(e=>['buy','sell','split'].includes(e.kind));
  const pending=account.available===null?0:Math.max(0,cash-account.available);
  const seed=compactSeed({...basis,entries,pending});
  const initial=money(money(cash+shares*q.price)+satelliteMark(other,prices,now)!.value);
  if(initial<=0) return null;
  return {origin:{...basis,initial,other,snapshotAt:new Date(at).toISOString(),quoteAt:q.at},seed};
}

const storage=(owner:string)=>paperStore('origin:'+snapshotOwner(owner));
export async function readOrigin(owner:string,db=storage(owner)):Promise<OriginRecord|null> {
  const result=await db('read') as {state:OriginRecord|null};
  return result.state;
}

// Revision zero is insert-only. If two workers race, always use the winner.
export async function ensureOrigin(owner:string,record:OriginRecord,db=storage(owner)):Promise<OriginRecord|null> {
  if(await db('save',{revision:0,state:record,days:[]})===true) return record;
  return readOrigin(owner,db);
}
