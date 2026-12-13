import { config } from '../../server/config.mjs';
import { market } from '../../server/market.mjs';
import { store } from '../../server/store.mjs';
import { alertMessage, alertSlot } from '../ai/market-alert';
import { marketTime, newYorkDay } from '../ai/market-clock.mjs';
import { indicators } from '../ai/metrics';
import { DEFAULT_RISK_SETTINGS, type RiskSettings, type ResearchPreview } from '../ai/types';
import type { Market } from '../portfolio';
import { runAnalysis } from './ai';
import { sendMarketPush } from './web-push';
import type { PushSubscription } from 'web-push';

type Slot=NonNullable<ReturnType<typeof alertSlot>>;
export interface Preferences {
  day:string; asOf:string; risk:RiskSettings; handledIds:string[]; holdBuys:boolean; ai:boolean; conflict:boolean;
}
type Claim={slot:string;preferences:Preferences|null;previous:number|null};
type Work=(op:string, data?:object)=>Promise<unknown>;
type Message=ReturnType<typeof alertMessage>;

export function marketWork(owner:string,token:string|null):Work {
  return (op,payload={})=>store('market_work',{op,owner,token,payload});
}

// Take all values from one pass through the very same preview used on screen.
// Capturing the quote is important at the close: the newest complete daily bar
// may already be today's close and must not serve as its own comparison price.
export async function scanMarket(settings:Preferences|null, source={store,market}) {
  const quotes:Record<string,Market>={};
  let masked=true;
  const data=await runAnalysis({
    requestId:crypto.randomUUID(),mode:'short',news:false,preview:true,
    risk:{...(settings?.risk??DEFAULT_RISK_SETTINGS),research:true}
  },{
    store:async action=>{
      if(action!=='state_get') throw Error('Read-only scan');
      const saved=await source.store(action);
      masked=!!saved?.state?.preferences?.mask;
      return saved;
    },
    market:async args=>{
      const q=await source.market(args);
      if(args?.symbol) quotes[args.symbol]=q;
      return q;
    },
    fetch:async()=>{throw Error('No model calls for alerts');}
  }) as ResearchPreview;
  return {data,masked,quote:quotes.TQQQ};
}

export function summarize(slot:Slot,claim:Claim,scan:Awaited<ReturnType<typeof scanMarket>>|null,now:number) {
  const quote=scan?.quote;
  const quoteAt=quote?.at??'';
  const time=Date.parse(quoteAt);
  const fresh=!!quote && time>=Date.parse(marketTime(slot.day,9,30)) && time<=now+60000 && time>now-1200000;
  const prior=quote?indicators(quote,now).recentCloses.filter(c=>newYorkDay(Date.parse(c.at))<slot.day).at(-1)?.price:null;
  const prefs=claim.preferences?.day===slot.day?claim.preferences:null;
  const plan=scan?.data.dayPlan;
  const usable=plan && Date.parse(plan.expiresAt)>now && !prefs?.conflict && !slot.close;
  const message=alertMessage(slot,{
    price:fresh?quote.price:0,quoteAt,previous:claim.previous,prior:prior??null,
    plan:usable?plan:undefined,masked:scan?.masked??true,handledIds:prefs?.handledIds??[],holdBuys:!!prefs?.holdBuys
  });
  const wait=!fresh || (slot.close?time<Date.parse(slot.end):!plan || (plan.blocked && /时段|报价|日线/.test(plan.reason??'')));
  return {message,price:fresh?quote.price:null,retry:wait && now<Date.parse(slot.at)+4*60000};
}

interface Watch {
  now:()=>number;work:Work;scan:typeof scanMarket;
  send:(device:PushSubscription,msg:Message)=>Promise<'sent'|'failed'|'expired'>;
  remove:(endpoint:string)=>Promise<unknown>;
}

export async function runWatch({now,work,scan,send,remove}:Watch) {
  const claim=await work('claim') as Claim|null;
  if (!claim) return 401;
  const probe=claim.slot.startsWith('probe-');
  const slot=alertSlot(now());
  if (!probe && (!slot || claim.slot!==slot.day+' '+slot.key)) {
    await work('skipped');
    return 200;
  }
  const reading=await scan(claim.preferences).catch(()=>null);
  if(probe) {
    // The one-time installation check exercises the live quote and the free
    // preview, without saving a report, logging a price or listing devices.
    await work('verified',{preview:!!reading,model:false,push:false});
    return 200;
  }
  if(!slot) return 200;
  const {message,price,retry}=summarize(slot,claim,reading,now());
  if(retry) { await work('retry'); return 200; }
  const devices=await work('record',{...message,price,at:slot.at}) as PushSubscription[]|null;
  if(!devices) return 200;
  const outcomes=await Promise.all(devices.map(async device=>{
    const outcome=await send(device,message).catch(()=>'failed');
    if(outcome==='expired') await remove(device.endpoint).catch(()=>{});
    return outcome;
  }));
  const count=(type:string)=>outcomes.filter(x=>x===type).length;
  await work('done',{preview:!!reading,quote:price!==null,sent:count('sent'),failed:count('failed'),expired:count('expired')});
  return 200;
}

export async function marketWatch(token:string) {
  const owner=config().accountKey;
  return runWatch({
    now:Date.now,work:marketWork(owner,token),scan:scanMarket,send:sendMarketPush,
    remove:target=>store('push',{op:'remove',owner,target,details:{}})
  });
}
