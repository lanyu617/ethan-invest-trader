import { availableCash, missedCheck, observationSlot, waitingForOpen } from './derivative-clock';
import { earlyClose, marketTime, newYorkDay } from './market-clock.mjs';
import { isTradingDay, nextDay } from './market-session';
import { INITIAL } from './paper-engine';
import type {
  DerivativeAccount, DerivativeKey, DerivativePosition, DerivativeState,
  DerivativeTick, Direction, InstrumentQuote, OptionQuote,
} from './derivative-types';

// One long standard QQQ option or one MNQ contract. "short" describes the
// market direction, so the option account buys a put and never writes one.
const optionSize=100, optionFee=.65, optionBudget=800;
const tickSize=.25, pointValue=2, futureFee=1.5, paperMargin=5000;
const minute=60000;
const cents=(n:number)=>Math.round((n+1e-9)*100)/100;
const sign=(d:Direction)=>d==='long'?1:-1;

function account(prior?:DerivativeAccount,initial=INITIAL):DerivativeAccount {
  return {cash:prior?.cash??initial,equity:prior?.equity??initial,position:prior?.position??null,
    fills:[],note:'',incomplete:!!prior?.position};
}
function gap(a:DerivativeAccount,note:string) {
  a.incomplete=true;
  a.note=note;
}

// A delayed trade is not a two-sided quote. Charge adverse slippage at
// both fills and retain the original last trade, not a fictitious order book.
function optionPrices(q:OptionQuote) {
  if(q.last===undefined) return {buy:q.ask,sell:q.bid};
  const slip=Math.max(5,Math.ceil(q.last-1e-9))/100; // 1% rounded up to cents
  return {buy:cents(q.last+slip),sell:Math.max(0,cents(q.last-slip))};
}

function validContract(q:InstrumentQuote,day:string) {
  if(!isTradingDay(q.expiry)) return false;
  if(q.kind==='option'){
    const strike=Math.round(q.strike*1000);
    const code=q.expiry.slice(2).replaceAll('-','')+(q.right==='call'?'C':'P');
    const priced=q.last===undefined
      ? Number.isFinite(q.bid) && Number.isFinite(q.ask) && q.bid>=0 && q.ask>0 && q.ask>=q.bid
      : Number.isFinite(q.last) && q.last>0 && q.ask===undefined && q.bid===undefined;
    return q.expiry>=day && (q.right==='call'||q.right==='put') && q.strike>0 &&
      Number.isSafeInteger(strike) && strike<=99999999 && strike/1000===q.strike &&
      q.symbol==='QQQ'+code+String(strike).padStart(8,'0') && priced;
  }
  // A quarterly MNQ contract stops trading at the open on expiration day.
  // Never roll an outstanding position onto the next contract.
  const month=Number(q.expiry.slice(5,7));
  return q.expiry>day && month%3===0 &&
    q.symbol==='MNQ'+'HMUZ'[month/3-1]+q.expiry.slice(2,4)+'.CME' &&
    ((q.bid===undefined && q.ask===undefined) || (q.bid!==undefined && q.ask!==undefined && q.bid>0 && q.ask>=q.bid &&
      Number.isSafeInteger(q.bid/tickSize) && Number.isSafeInteger(q.ask/tickSize))) &&
    Number.isSafeInteger(q.price/tickSize) && q.price>tickSize;
}

function fresh(t:DerivativeTick,at:string,minutes:number) {
  const time=Date.parse(at);
  const until=Date.parse(marketTime(t.day,earlyClose(t.day)?13:16));
  return time>=Date.parse(marketTime(t.day,9,30)) && time<=until && time<=t.now && t.now-time<minutes*minute;
}

// Initial and subsequent marks include paid fees only. MNQ cash is collateral,
// not a purchase of the full contract notional. Keep margin separate from P&L.
function mark(a:DerivativeAccount,p:DerivativePosition) {
  const q=p.quote;
  const value=q.kind==='option'?optionPrices(q).sell*optionSize:(q.price-p.entry)*sign(p.direction)*pointValue;
  a.equity=cents(a.cash+value);
  a.position=p;
}

function enter(a:DerivativeAccount,q:InstrumentQuote,direction:Direction,t:DerivativeTick,at:string) {
  const available=availableCash(a.cash,t);
  let price:number,fee:number;
  if(q.kind==='option'){
    if(q.right!==(direction==='long'?'call':'put') || q.expiry<=t.day || q.expiry>nextDay(t.day,4))
      return gap(a,'期权方向或到期日不符');
    const {buy,sell}=optionPrices(q);
    if(!sell) return gap(a,'缺少可用的期权退出价');
    if(q.last===undefined && buy-sell>(buy+sell)*.05+1e-9) { a.note='期权价差超过 10%'; return; }
    price=buy;
    fee=optionFee;
    const cost=cents(price*optionSize+fee);
    if(cost>Math.min(optionBudget,available)) { a.note='权利金和费用超出预算'; return; }
    a.cash=cents(a.cash-cost);
  } else {
    price=(direction==='long'?q.ask:q.bid) ?? q.price+sign(direction)*tickSize;
    fee=futureFee;
    if(available-fee<paperMargin) { a.note='模拟保证金不足'; return; }
    a.cash=cents(a.cash-fee);
  }
  const reason=direction==='long'?'早盘上涨':'早盘下跌';
  a.fills.push({action:'open',direction,symbol:q.symbol,at,quoteAt:q.at,price,fee,reason,pnl:null});
  mark(a,{direction,quote:q,entry:price,openedAt:at});
  a.note='持仓中';
}

function checkExit(a:DerivativeAccount,p:DerivativePosition,q:InstrumentQuote,t:DerivativeTick,at:string) {
  const {entry,direction}=p;
  const carry=newYorkDay(Date.parse(p.openedAt))<t.day;
  const option=q.kind==='option';
  const price=option?optionPrices(q).sell:(direction==='long'?q.bid:q.ask) ?? q.price-sign(direction)*tickSize;
  if(!price){
    // A zero liquidation mark is not a fill. Preserve the outstanding lot
    // and its full loss until we observe a tradable price or reconcile it.
    mark(a,{...p,quote:q});
    return gap(a,'期权退出价为零，平仓待核对');
  }
  const move=option?price/entry-1:(q.price-entry)*sign(direction);
  const reason=carry?'补平隔夜持仓':move<=(option?-.3:-100)+1e-9?'止损':
    move>=(option ? .5 : 150)-1e-9?'止盈':t.slot>='12:00'?'定时平仓':null;
  if(!reason) {
    mark(a,{...p,quote:q});
    a.note='持仓中';
    return;
  }
  // Observe only the sampled quotes. Even on a gap, close at the observed
  // price with any slippage, never at an unobserved threshold price.
  const fee=option?optionFee:futureFee;
  const profit=(price-entry)*(option?optionSize:pointValue*sign(direction));
  a.cash=cents(a.cash+(option?price*optionSize:profit)-fee);
  a.equity=a.cash;
  a.position=null;
  a.fills.push({action:'close',direction,symbol:q.symbol,at,quoteAt:q.at,price,fee,reason,pnl:cents(profit-2*fee)});
  a.note=reason;
}

function advance(k:DerivativeKey,s:DerivativeState,t:DerivativeTick,previous:DerivativeState|null) {
  const a=s[k], p=a.position, q=t[k];
  if(p){
    // Missing an observation invalidates the path even if a later exit fills.
    if(!previous || missedCheck(Date.parse(previous.asOf),t,previous.monitoring)) a.incomplete=true;
    if(p.quote.expiry<s.day || (k==='future' && p.quote.expiry===s.day))
      return gap(a,'合约已到期，结算待核对');
    if(!q || q.kind!==k || !validContract(q,s.day) || q.symbol!==p.quote.symbol ||
      q.expiry!==p.quote.expiry || !fresh(t,q.at,t.minute || q.bid!==undefined?2:20) || Date.parse(q.at)<=Date.parse(p.quote.at) ||
      Date.parse(q.at)<=Date.parse(p.openedAt))
      return gap(a,'持仓报价缺失，平仓待核对');
    return checkExit(a,p,q,t,s.asOf);
  }
  // Closing a carried contract consumes this account's trading day.
  if(t.minute || a.fills.length) return;
  if(!s.anchor) return gap(a,'缺少 09:32 QQQ 报价');
  if(s.slot==='09:32') { a.note='等待 10:00 信号'; return; }
  if(!s.signalAt) return gap(a,'缺少 10:00 QQQ 报价');
  if(!s.direction) { a.note='涨跌幅未达 0.35%'; return; }
  if(s.slot==='10:00') { a.note='等待 10:30 入场'; return; }
  if(s.slot!=='10:30'){
    if(!previous || previous.slot<'10:30') gap(a,'缺少 10:30 入场记录');
    return;
  }
  if(!q || q.kind!==k || !validContract(q,s.day) || !fresh(t,q.at,q.bid!==undefined?2:20) || Date.parse(q.at)<=Date.parse(s.signalAt))
    return gap(a,k==='option'?'缺少有效期权报价':'缺少有效期货报价');
  enter(a,q,s.direction,t,s.asOf);
}

// Replayable from the previous checkpoint and this observation alone. Each
// scheduled observation can contribute at most once, including failed quotes.
export function stepDerivatives(previous:DerivativeState|null,t:DerivativeTick):DerivativeState {
  const slot=observationSlot(t);
  if(!slot){
    if(previous) return previous;
    throw Error('Invalid derivative observation');
  }
  if(previous && (previous.day>t.day || Date.parse(previous.asOf)>=t.now ||
    previous.day===t.day && (previous.closed || previous.slot>=t.slot))) return previous;
  const same=previous?.day===t.day?previous:null;
  const s:DerivativeState={
    day:t.day,slot:t.slot,asOf:new Date(t.now).toISOString(),closed:slot.close,
    anchor:same?.anchor??null,changePct:same?.changePct??null,direction:same?.direction??null,signalAt:same?.signalAt??null,
    option:same?{...same.option,fills:[...same.option.fills]}:account(previous?.option,t.initialCash),
    future:same?{...same.future,fills:[...same.future.fills]}:account(previous?.future,t.initialCash),
  };
  if(waitingForOpen(t,previous)){
    s.waitingForOpen=true;
    s.option.note=s.future.note='已记录起始资金，等待下一交易日';
    return s;
  }
  if(t.minute || same?.monitoring) s.monitoring=true;
  const q=t.qqq;
  if(!t.minute && q && q.price>0 && Number.isFinite(q.price) && fresh(t,q.at,5)){
    if(s.slot==='09:32') s.anchor={at:q.at,price:q.price};
    if(s.slot==='10:00' && s.anchor && Date.parse(q.at)>Date.parse(s.anchor.at)){
      s.signalAt=s.asOf;
      s.changePct=100*(q.price/s.anchor.price-1);
      if(Math.abs(s.changePct)>=.35-1e-9) s.direction=s.changePct>0?'long':'short';
    }
  }
  advance('option',s,t,same);
  advance('future',s,t,same);
  return s;
}
