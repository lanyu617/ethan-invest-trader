import { availableCash, missedCheck, observationSlot, waitingForOpen, type PaperObservation } from './derivative-clock';
import { marketTime } from './market-clock.mjs';
import { nextDay,isTradingDay } from './market-session';
import { INITIAL } from './paper-engine';

export const universe=['NVDA','AMD','TSLA','META','AAPL','MSFT','AMZN','AVGO','QQQ','SPY'] as const;
export const legs=['stock','option'] as const;
export type Leg=typeof legs[number];
export type Book={bid:number;ask:number;at:number};
type Quotes=Record<string,Book>;
type Signal={symbol:string;move:number;expiry?:string;underlying:string;at:number};
type Position={signal:Signal;units:number;cost:number;opened:number;marked?:number};
type Account={cash:number;equity:number;signal?:Signal;holding?:Position;note:string;gap:boolean;
  fills:{symbol:string;at:number;price:number;fee:number;units:number;side:'buy'|'sell';pnl?:number}[]};
export type Session={day:string;slot:string;now:number;anchor:Quotes;stock:Account;option:Account;
  waitingForOpen?:boolean;monitoring?:boolean};
export type Tick=PaperObservation & {quotes:Quotes};
export type ShortPoint={day:string;equity:Record<Leg,number>;gaps:Record<Leg,boolean>;closed:boolean;
  trades?:Record<Leg,number>;fees?:Record<Leg,number>};
export type ShortHistory={points:ShortPoint[];details:Session[]};
const cents=(n:number)=>Math.round(n*100)/100;
const mid=(q:Book)=>(q.bid+q.ask)/2;
function usable(t:Tick,symbol:string,option=false,exit=false) {
  const q=t.quotes[symbol];
  const slot=observationSlot(t);
  if(!q || !slot || !(q.bid>0 && q.ask>=q.bid) || !Number.isFinite(q.bid) || !Number.isFinite(q.ask) ||
    !Number.isSafeInteger(q.at) || q.at>t.now || t.now-q.at>90000 ||
    q.at<Date.parse(marketTime(t.day,9,30)) || q.at>Date.parse(slot.end) ||
    (!exit && (q.ask-q.bid)/mid(q)>(option ? .08 : .002))) return;
  return q;
}
function freshAccount(prior?:Account,initial=INITIAL):Account {
  const pending=prior?.holding;
  return {cash:prior?.cash??initial,equity:prior?.equity??initial,holding:pending,
    note:pending?'隔夜未平仓，暂停开仓':'等待早盘信号',gap:!!pending,fills:[]};
}
function propose(s:Session,k:Leg,t:Tick) {
  const a=s[k];
  const candidates=universe.filter(key=>k==='option'?key==='QQQ'||key==='SPY':key!=='SPY');
  const moves=candidates.map(symbol=>{
    const q=usable(t,symbol),base=s.anchor[symbol];
    if(!base || !q || q.at<=base.at) return null;
    return {symbol,price:mid(q),move:100*(mid(q)/mid(base)-1)};
  });
  if(moves.some(v=>!v)) {a.gap=true;a.note='开盘或信号盘口不齐，跳过排名';return;}
  const list=moves.filter(v=>v!==null);
  const index=list.find(v=>v.symbol==='QQQ')!;
  const option=k==='option';
  const best=list.filter(v=>option || v.symbol!=='QQQ').sort((x,y)=>option?
    Math.abs(y.move)-Math.abs(x.move):y.move-x.move)[0];
  if(option ? Math.abs(best.move)<.45 || list.some(v=>v.move*best.move<=0)
    : best.move<1.5 || best.move-index.move<1 || index.move<0){
    a.note='动量或相对强度不足';return;
  }
  let symbol=best.symbol,expiry:string|undefined;
  if(option){
    expiry=nextDay(t.day);
    while(!isTradingDay(expiry)) expiry=nextDay(expiry);
    const strike=Math.round(best.price);
    symbol+=expiry.slice(2).replaceAll('-','')+(best.move>0?'C':'P')+String(strike*1000).padStart(8,'0');
  }
  a.signal={symbol,underlying:best.symbol,expiry,move:best.move,at:t.now};
  a.note='已锁定标的，等待 10:30 确认';
}
function execute(s:Session,k:Leg,t:Tick) {
  const a=s[k],p=a.holding,op=k==='option',multiplier=op?100:1;
  const fee=(value:number)=>op ? .65 : cents(value*.001);
  if(!p && (t.minute || a.fills.length)) return;
  if(!p && t.slot==='10:00') return propose(s,k,t);
  const signal=p?.signal??a.signal;
  if(!signal) return;
  const gap=(note:string)=>{a.gap=true;a.note=note;};
  if(!p && t.slot!=='10:30'){
    if(t.slot>'10:30' && a.note.startsWith('已锁定')) gap('错过入场时点');
    return;
  }
  if(signal.expiry && t.day>signal.expiry) return gap('合约已过期，待核对结算，账户冻结');
  const q=usable(t,signal.symbol,op,!!p);
  if(!q || q.at<=(p?.marked??p?.opened??signal.at)) return gap(p?'缺少有效退出盘口，保留上次估值':'入场盘口缺失或点差过宽');
  if(!p){
    const confirm=usable(t,signal.underlying),base=s.anchor[signal.underlying];
    if(!confirm || !base || confirm.at<=signal.at) return gap('缺少确认行情');
    if(100*(mid(confirm)/mid(base)-1)/signal.move<.75){a.note='动量回落，取消入场';return;}
    const available=availableCash(a.cash,t);
    const units=op?1:Math.floor(available*.8/q.ask);
    const value=q.ask*units*multiplier,cost=cents(value+fee(value));
    if(!units || cost>available*(op ? .08 : 1)){a.note='超出可用额度';return;}
    a.cash=cents(a.cash-cost);
    a.holding={signal,units,cost,opened:t.now};
    a.fills.push({symbol:signal.symbol,side:'buy',units,at:t.now,price:q.ask,fee:fee(value)});
    a.equity=cents(a.cash+units*q.bid*multiplier);
    a.note='持仓观察';return;
  }
  const value=q.bid*p.units*multiplier,net=cents(value-fee(value)),gain=net/p.cost-1;
  a.equity=cents(a.cash+value);
  const exit=gain<=(op?-.30:-.02)?'止损':gain>=(op ? .50 : .04)?'止盈':
    t.slot>='12:00' || p.opened<Date.parse(marketTime(t.day,9,30))?'定时退出':'';
  if(!exit){p.marked=q.at;a.note='持仓观察';return;}
  a.equity=a.cash=cents(a.cash+net);
  a.note=exit;
  a.fills.push({symbol:signal.symbol,side:'sell',units:p.units,at:t.now,price:q.bid,fee:fee(value),pnl:cents(net-p.cost)});
  delete a.holding;
}
export function stepShort(previous:Session|null,t:Tick):Session|null{
  if(!observationSlot(t) || (previous && (previous.now>=t.now ||
    previous.day>t.day || previous.day===t.day && previous.slot>=t.slot))) return null;
  const same=previous?.day===t.day;
  const s:Session=same?structuredClone(previous!):{day:t.day,slot:t.slot,now:t.now,
    anchor:{},stock:freshAccount(previous?.stock,t.initialCash),option:freshAccount(previous?.option,t.initialCash)};
  s.slot=t.slot;s.now=t.now;
  if(waitingForOpen(t,previous)){
    s.waitingForOpen=true;
    s.stock.note=s.option.note='已记录起始资金，等待下一交易日';
    return s;
  }
  if(t.minute) s.monitoring=true;
  if(!t.minute && t.slot==='09:32') for(const key of universe){
    const q=usable(t,key);
    if(q) s.anchor[key]=q;
  }
  for(const k of legs){
    if(!t.minute && t.slot>'10:00' && (!same || previous!.slot<'10:00')){
      s[k].gap=true;s[k].note='缺少 10:00 信号';
    }
    if(s[k].holding && same && missedCheck(previous!.now,t,previous!.monitoring)) s[k].gap=true;
    execute(s,k,t);
  }
  return s;
}
