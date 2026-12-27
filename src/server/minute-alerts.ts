import type { PushSubscription } from 'web-push';
import { store } from '../../server/store.mjs';
import { marketTime } from '../ai/market-clock.mjs';
import { minuteSlot } from '../ai/derivative-clock';
import { parseAlerts, type AlertRules } from '../lib/alert-rules';
import type { PaperBar } from './paper-bars';
import type { LivePrice } from './schwab-client';
import { sendMarketPush } from './web-push';
import { alertEvent,recordAlert } from './alert-history';

type Latch={active:number;last:number[];bar:number};
type Registration={rules:AlertRules;previous?:Latch;revision:number|null};
type Delivery={masked:boolean;devices:PushSubscription[]};
type Session=NonNullable<ReturnType<typeof minuteSlot>>;
const minute=60000;

// An extreme can touch a level without the bar closing beyond it. A close
// back inside the band rearms the next crossing, independently per level.
export function crossing(rules:AlertRules,bar:PaperBar,prior:number|null,previous?:Latch){
  const time=Date.parse(bar.at)/minute;
  if(rules.mode!=='minute' || !Number.isSafeInteger(time) || (previous && previous.bar>=time) ||
    ![bar.low,bar.high,bar.open,bar.close].every(n=>Number.isFinite(n)&&n>0) ||
    Math.max(bar.open,bar.close)>bar.high || Math.min(bar.open,bar.close)<bar.low)return null;
  const state:Latch={active:0,last:previous?.last.slice()??[0,0,0],bar:time};
  const hits:string[]=[];
  function level(index:number,label:string,touch:boolean,beyond:boolean) {
    const mask=1<<index;
    if(beyond)state.active|=mask;
    if(!touch || ((previous?.active??0)&mask) || (state.last[index] && time-state.last[index]<(rules.cooldown??15)))return;
    state.last[index]=time;
    hits.push(label);
  }
  if(rules.above!==null)level(0,'触及上方价格',bar.high>=rules.above,bar.close>=rules.above);
  if(rules.below!==null)level(1,'触及下方价格',bar.low<=rules.below,bar.close<=rules.below);
  if(rules.move!==null) {
    const threshold=rules.move;
    if(prior && Number.isFinite(prior) && prior>0) {
      const beyond=(price:number)=>Math.abs(price/prior-1)*100+1e-9>=threshold;
      level(2,'涨跌幅达标',beyond(bar.low)||beyond(bar.high),beyond(bar.close));
    } else state.active|=(previous?.active??0)&4;
  }
  return {hits,state};
}

export async function minuteRegistration(owner:string,token:string):Promise<Registration|null>{
  const current=await store('minute_alert',{owner,token,op:'read',payload:{}}) as Registration|null;
  if(!current || current.rules?.mode!=='minute')return null;
  return {...current,rules:parseAlerts(current.rules)};
}

export function minuteMessage(session:Session,bar:PaperBar,hits:string[],masked:boolean){
  const at=new Date(bar.at).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  return {
    title:masked?'ETHAN · 行情提醒':'TQQQ · '+hits.join(' · '),
    body:masked?'分钟行情达到已设条件，打开应用查看。':
      '北京 '+at+' 分钟线 · 低 $'+bar.low.toFixed(2)+' / 高 $'+bar.high.toFixed(2)+'。触价不代表成交。',
    tag:'tqqq-minute-'+session.day+'-'+Math.floor(Date.parse(bar.at)/minute)
  };
}

const transport={
  async commit(owner:string,token:string,payload:object){
    return await store('minute_alert',{owner,token,op:'commit',payload}) as Delivery|null;
  },
  send:sendMarketPush,
  record:recordAlert,
  remove:(owner:string,target:string)=>store('push',{op:'remove',owner,target,details:{}})
};

// Only an authenticated, current market-session task may call this. The
// transaction verifies its ticket again and reserves the delivery before
// exposing any device to this server. A probe can never reach that branch.
export async function deliverMinute(owner:string,token:string,registration:Registration,
  now:number,quote:LivePrice|undefined,rows:PaperBar[],prior:number|null,io=transport) {
  const session=minuteSlot(now);
  if(!session || !quote?.realtime || !Number.isFinite(Date.parse(quote.at)) ||
    Date.parse(quote.at)>now+1000 || Date.parse(quote.at)<now-120000 ||
    Date.parse(quote.at)<Date.parse(marketTime(session.day,9,30)))return;
  const start=Date.parse(marketTime(session.day,9,30));
  const until=Math.min(Math.floor(now/minute)*minute,Date.parse(session.end));
  const bar=rows.findLast(b=>Date.parse(b.at)>=Math.max(start,until-2*minute) && Date.parse(b.at)+minute<=until);
  if(!bar)return;
  const result=crossing(registration.rules,bar,prior,registration.previous);
  if(!result)return;
  const {hits,state}=result;
  const claimed=await io.commit(owner,token,{revision:registration.revision,rules:registration.rules,state,hit:!!hits.length});
  if(!claimed || !hits.length)return;
  const message=minuteMessage(session,bar,hits,claimed.masked!==false);
  const outcomes=await Promise.all(claimed.devices.map(async device=>{
    const status=await io.send(device,message).catch(()=>'failed' as const);
    if(status==='expired')await io.remove(owner,device.endpoint).catch(()=>{});
    return status;
  }));
  await io.record?.(owner,alertEvent('minute',minuteMessage(session,bar,hits,false),now,outcomes)).catch(()=>{});
}
