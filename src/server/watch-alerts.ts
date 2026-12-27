import type {PushSubscription} from 'web-push';
import {store} from '../../server/store.mjs';
import {minuteSlot} from '../ai/derivative-clock';
import {marketTime} from '../ai/market-clock.mjs';
import {parseWatch,watchesPrice,watchesAccount,type WatchSettings} from '../lib/watch-alerts';
import type {Prices} from '../lib/broker-portfolio';
import {book,symbolOf} from '../portfolio';
import {cloudSchwab,type SchwabView} from './schwab';
import {openPrivate,sealPrivate} from './scheduled-review';
import {sendMarketPush} from './web-push';
import {alertEvent,recordAlert,type AlertMessage} from './alert-history';

interface Condition {active:boolean;last?:number}
interface Sample {
  account:string;at:number;assets:number;deposits:number;withdrawals:number;
  level:number;peak:number;
}
interface WatchState {day:string;levels:Record<string,Condition>;account?:string;sample?:Sample}
type Feed={view:SchwabView;prices:Prices};
type Registration={rules:WatchSettings;revision:number|null;sealed:string|null};
type Claim={devices:PushSubscription[];masked:boolean};
const usd=(n:number)=>'$'+n.toFixed(2);
const minute=60000;

// A new trading day starts a new series. External deposits are treated as
// starting capital and withdrawals are returned to the ending balance, so
// withdrawing cash does not by itself create a drawdown.
function sample(previous:Sample|undefined,next:Omit<Sample,'level'|'peak'>):Sample {
  const start={...next,level:1,peak:1};
  if(!previous||previous.account!==next.account)return start;
  if(previous.at>=next.at)return previous;
  const deposits=next.deposits-previous.deposits,withdrawals=next.withdrawals-previous.withdrawals;
  if(deposits<0||withdrawals<0||previous.assets+deposits<=0)return start;
  const level=previous.level*(next.assets+withdrawals)/(previous.assets+deposits);
  if(!Number.isFinite(level)||level<0)return start;
  return {...next,level,peak:Math.max(previous.peak,level)};
}

export function evaluateWatch(rules:WatchSettings,previous:WatchState|null,feed:Feed,now:number) {
  const session=minuteSlot(now);
  if(!session||session.close)return null;
  const open=Date.parse(marketTime(session.day,9,30));
  const last=previous?.day===session.day?previous:null;
  const state:WatchState={day:session.day,levels:{}};
  const hits:string[]=[];
  function check(key:string,threshold:number|null,condition:boolean|null,label:string) {
    if(threshold===null)return;
    const id=key+':'+threshold;
    const old=last?.levels[id];
    if(condition===null) {
      if(old)state.levels[id]=old;
      return;
    }
    const next:Condition={active:condition,last:old?.last};
    if(condition&&!old?.active&&(!old?.last||now-old.last>=15*minute)) {
      next.last=now;
      hits.push(label);
    }
    state.levels[id]=next;
  }
  const {view,prices}=feed;
  // Account-based alerts require one recent, reconciled snapshot from the same session.
  const needsAccount=watchesAccount(rules)||rules.items.some(row=>row.loss!==null||row.profit!==null);
  const snap=needsAccount&&view.status==='connected'&&!view.warning?view.snapshot:undefined;
  const account=snap&&snap.accounts.length===1&&snap.at>=open&&snap.at<=now&&now-snap.at<=12*minute?
    snap.accounts[0]:null;
  const ledger=account&&!account.mismatch&&account.history&&!account.history.incomplete?
    book(account.history.entries):null;
  const ref=account&&ledger?account.id:last?.account;
  if(needsAccount)state.account=ref;
  const assets=account?.liquidation;
  const value=ledger&&typeof assets==='number'&&Number.isFinite(assets)?assets:null;
  const {high,low,drawdown}=rules.account;
  if(drawdown!==null) {
    if(value!==null&&ledger&&account&&snap) {
      state.sample=sample(last?.sample,{account:account.id,at:snap.at,assets:value,
        deposits:ledger.deposits,withdrawals:ledger.withdrawals});
    } else if(last?.sample&&last.sample.account===ref)state.sample=last.sample;
  }
  check(ref+':high',high,value===null?null:value>=high!,'账户净值 '+usd(value??0)+' ≥ '+usd(high??0));
  check(ref+':low',low,value===null?null:value<=low!,'账户净值 '+usd(value??0)+' ≤ '+usd(low??0));
  const drop=value!==null&&state.sample?(1-state.sample.level/state.sample.peak)*100:null;
  check(ref+':drop',drawdown,drop===null?null:drop+1e-9>=drawdown!,
    '日内净值回撤 '+(drop??0).toFixed(2)+'% ≥ '+drawdown+'%');

  for(const item of rules.items.filter(watchesPrice)) {
    const {symbol,above,below,move,profit,loss}=item;
    const q=prices[symbol],at=Date.parse(q?.at??'');
    const price=q?.realtime&&Number.isFinite(q.price)&&q.price>0&&at>=open&&at<=now&&now-at<=120000?q.price:null;
    check(symbol+':above',above,price===null?null:price>=above!,symbol+' '+usd(price??0)+' ≥ '+usd(above??0));
    check(symbol+':below',below,price===null?null:price<=below!,symbol+' '+usd(price??0)+' ≤ '+usd(below??0));
    const change=price!==null&&q.close&&q.close>0&&Number.isFinite(q.close)?(price/q.close-1)*100:null;
    check(symbol+':move',move,change===null?null:Math.abs(change)+1e-9>=move!,
      symbol+' 较昨收 '+((change??0)>0?'+':'')+(change??0).toFixed(2)+'%，达到 ±'+move+'%');
    if(profit===null&&loss===null)continue;
    const p=ledger?.positions.find(p=>p.symbol===symbol);
    const newerFill=ledger&&account?.history?.entries.some(entry=>
      (entry.kind==='buy'||entry.kind==='sell'||entry.kind==='split')&&symbolOf(entry)===symbol&&Date.parse(entry.at)>at);
    const gain=price!==null&&p&&p.shares>0&&!newerFill?p.shares*price-p.cost:null;
    const flat=ledger&&(!p||p.shares===0);
    const key=ref+':'+symbol;
    check(key+':profit',profit,flat?false:gain===null?null:gain+1e-9>=profit!,
      symbol+' 持仓浮盈 '+usd(gain??0)+' ≥ '+usd(profit??0));
    check(key+':loss',loss,flat?false:gain===null?null:-gain+1e-9>=loss!,
      symbol+' 持仓浮亏 '+usd(-(gain??0))+' ≥ '+usd(loss??0));
  }
  return {state,hits};
}

const services={
  now:Date.now,
  read:async(owner:string,token:string)=>await store('watch_alert',{owner,token,op:'read',payload:{}}) as Registration|null,
  commit:async(owner:string,token:string,payload:object)=>
    await store('watch_alert',{owner,token,op:'commit',payload}) as Claim|null,
  async feed(symbols:string[]):Promise<Feed> {
    const broker=cloudSchwab();
    return symbols.length?broker.feed(symbols):{view:await broker.sync('auto'),prices:{}};
  },
  send:sendMarketPush,
  record:recordAlert,
  remove:(owner:string,target:string)=>store('push',{op:'remove',owner,target,details:{}})
};

export function watchMessage(hits:string[],now:number,masked:boolean):AlertMessage {
  return {
    tag:'watch-'+Math.floor(now/minute),
    title:masked?'ETHAN · 自选提醒':'自选与账户 · '+hits.length+' 项提醒',
    body:masked?'已达到提醒条件，打开应用查看。':
      hits.slice(0,3).join('\n')+(hits.length>3?'\n另有 '+(hits.length-3)+' 项，打开查看。':'')
  };
}

// The existing single-use minute ticket is checked at read AND reservation.
// The watch list alone never opts anyone into additional polling or delivery.
export async function runWatchAlerts(owner:string,token:string,start:number,io=services) {
  const session=minuteSlot(start);
  if(!session||session.close)return;
  const registration=await io.read(owner,token);
  if(!registration)return;
  const rules=parseWatch(registration.rules);
  const symbols=rules.items.filter(watchesPrice).map(item=>item.symbol);
  if(!symbols.length&&!watchesAccount(rules))return;
  const previous=openPrivate(owner,'watch-state',registration.sealed) as WatchState|null;
  const feed=await io.feed(symbols);
  const now=io.now();
  if(Math.floor(now/minute)!==Math.floor(start/minute)||feed.view.status!=='connected')return;
  const result=evaluateWatch(rules,previous,feed,now);
  if(!result)return;
  const {hits,state}=result;
  const claim=await io.commit(owner,token,{rules:registration.rules,revision:registration.revision,
    sealed:sealPrivate(owner,'watch-state',state),hit:hits.length>0});
  if(!claim||!hits.length)return;
  const message=watchMessage(hits,now,claim.masked!==false);
  const outcomes=await Promise.all(claim.devices.map(async device=>{
    const status=await io.send(device,message).catch(()=>'failed' as const);
    if(status==='expired')await io.remove(owner,device.endpoint).catch(()=>{});
    return status;
  }));
  await io.record(owner,alertEvent('watch',{...message,body:hits.join('\n')},now,outcomes));
}
