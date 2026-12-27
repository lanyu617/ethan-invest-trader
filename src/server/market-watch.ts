import { heldIds } from '../ai/broker-orders';
import { config } from '../../server/config.mjs';
import { brokerMarket, type Source } from './broker-market';
import { brokerPortfolio } from '../lib/broker-portfolio';
import { cloudSchwab } from './schwab';
import { store } from '../../server/store.mjs';
import { alertMessage, alertSlot, isReviewSlot, ALERT_MINUTES } from '../ai/market-alert';
import { alertHit, parseAlerts, shouldNotify } from '../lib/alert-rules';
import { sameRisk } from '../ai/day-plan';
import { marketTime, newYorkDay } from '../ai/market-clock.mjs';
import { isTradingDay, nextDay } from '../ai/market-session';
import { indicators } from '../ai/metrics';
import { DEFAULT_RISK_SETTINGS, portfolioFingerprint, type AnalysisReport, type RiskSettings, type ResearchPreview } from '../ai/types';
import { decodeState, freshState } from '../core';
import type { Market } from '../portfolio';
import { modelConfigured, runAnalysis } from './ai';
import { dailyRequestId, sealReview } from './scheduled-review';
import { paperStore } from './performance';
import { scheduledPaper } from './paper-minute';
import { recordDerivatives } from './derivative-performance';
import type { Decision, PaperTick } from '../ai/paper-engine';
import { sendMarketPush } from './web-push';
import { alertEvent,recordAlert } from './alert-history';
import type { PushSubscription } from 'web-push';

type Slot=NonNullable<ReturnType<typeof alertSlot>>;
export interface Preferences {
  day:string; asOf:string; risk:RiskSettings; handledIds:string[]; holdBuys:boolean; ai:boolean; conflict:boolean; verdictAt?:string;
}
type Observation={at:string;price:number};
type Claim={slot:string;preferences:Preferences|null;previous:number|null;aiEnabled:boolean;observations?:Observation[]};
type Work=(op:string, data?:object)=>Promise<unknown>;
type Message=ReturnType<typeof alertMessage>;

export function marketWork(owner:string,token:string|null):Work {
  return (op,payload={})=>store('market_work',{op,owner,token,payload});
}

// Take all values from one pass through the very same preview used on screen.
// Capturing the quote is important at the close: the newest complete daily bar
// may already be today's close and must not serve as its own comparison price.
export async function scanMarket(settings:Preferences|null, inputs?: Source & { store:typeof store; fetch:typeof globalThis.fetch }) {
  const source = inputs ?? { store, fetch: globalThis.fetch, ...await brokerMarket() };
  const quotes:Record<string,Market>={};
  const saved=await source.store('state_get');
  const masked=!!saved?.state?.preferences?.mask;
  const risk={...(settings?.risk??DEFAULT_RISK_SETTINGS),research:true};
  const data=await runAnalysis({requestId:crypto.randomUUID(),mode:'short',news:false,preview:true,risk},{
    store:async action=>{
      if(action!=='state_get') throw Error('Read-only scan');
      return saved;
    },
    broker:source.broker,
    market:async args=>{
      const q=await source.market(args);
      if(args?.symbol) quotes[args.symbol]=q;
      return q;
    },
    fetch:async()=>{throw Error('No model calls for alerts');}
  }) as ResearchPreview;
  // Reuse the exact free-scan snapshot. No second round of external quotes.
  async function review(day:string,observations:Observation[]) {
    const result=await runAnalysis({requestId:dailyRequestId(day),mode:'short',news:true,risk},{
      store:async (action,args)=>action==='state_get'?saved:source.store(action,args),
      broker:source.broker,
      market:async args=>{
        const quote=args?.symbol && quotes[args.symbol];
        if(!quote) throw Error('Missing scan quote');
        return quote;
      },
      fetch:source.fetch
    },observations);
    if(!('content' in result) || !result.dayPlan?.verdict || result.dayPlan.day!==day) throw Error('Invalid review');
    return result;
  }
  async function recheck() {
    const latest=await source.store('state_get');
    const state=latest?.state?decodeState(JSON.stringify(latest.state)):freshState();
    const updated = source.broker ? brokerPortfolio(state,await cloudSchwab().sync('auto')).state : state;
    return {masked:!!state.preferences.mask,changed:portfolioFingerprint(updated)!==data.portfolioFingerprint};
  }
  const decision:{model?:string;reason?:string;costMicros?:number}={};
  const orderFeed=source.broker?.snapshot?.accounts[0]?.orderFeed;
  return {data,masked,alerts:parseAlerts(saved?.state?.preferences?.alerts),orderFeed,quote:quotes.TQQQ,qqq:quotes.QQQ,review,recheck,decision};
}

export function summarize(slot:Slot,claim:Claim,scan:Awaited<ReturnType<typeof scanMarket>>|null,now:number,sampledAt=now) {
  const raw=scan?.quote;
  // A trade after the bell is not the closing print. Prefer the verified
  // session bar, and wait for it on the existing retry schedule otherwise.
  const close=slot.close && raw?.dailySource==='Schwab' && Date.parse(slot.end)<=sampledAt
    ? raw.marks.findLast(m=>m.price>0 && Date.parse(m.at)===Date.parse(slot.end)) : null;
  const quote=close && raw ? {...raw,at:close.at,price:close.price}:raw;
  const quoteAt=quote?.at??'';
  const time=Date.parse(quoteAt);
  const fresh=!!quote && time>=Date.parse(marketTime(slot.day,9,30)) && time<=now+60000 && time>now-1200000;
  let previous=nextDay(slot.day,-1);
  while(!isTradingDay(previous)) previous=nextDay(previous,-1);
  const prior=quote?indicators(quote,now).recentCloses.findLast(c=>newYorkDay(Date.parse(c.at))===previous)?.price:null;
  const prefs=claim.preferences?.day===slot.day?claim.preferences:null;
  const plan=scan?.data.dayPlan;
  const usable=plan && Date.parse(plan.expiresAt)>now && !prefs?.conflict && !slot.close;
  const message=alertMessage(slot,{
    price:fresh?quote.price:0,quoteAt,previous:claim.previous,prior:prior??null,
    plan:usable?plan:undefined,masked:scan?.masked??true,handledIds:plan && scan?.orderFeed ? heldIds(plan,scan.orderFeed,now) : prefs?.handledIds??[],holdBuys:!!prefs?.holdBuys
  });
  const wait=!fresh || (slot.close?time!==Date.parse(slot.end):!plan || (plan.blocked && /时段|报价|日线/.test(plan.reason??'')));
  const eligible=slot.close ? !!close || (time===Date.parse(slot.end) && quote?.source==='嘉信休市 / 盘外') : quote?.source==='嘉信实时';
  const hit=scan?.alerts && fresh && (!!close || time>sampledAt-120000) && time<=sampledAt && eligible
    ? alertHit(scan.alerts,quote.price,prior) : '';
  if(hit && !scan?.masked) message.title+=' · '+hit;
  return {message,hit,quoteAt,price:fresh?quote.price:null,retry:wait && now<Date.parse(slot.at)+4*60000};
}

interface Watch {
  now:()=>number;work:Work;scan:typeof scanMarket;
  track?:(tick:PaperTick)=>Promise<string>;
  short?:(tick:{day:string;slot:string})=>Promise<string>;
  derivatives?:(tick:Parameters<typeof recordDerivatives>[1])=>Promise<string>;
  streamCheck?:()=>Promise<object>;
  paperReady?:()=>Promise<boolean>;
  fallbackRules?:()=>Promise<ReturnType<typeof parseAlerts>>;
  record?:(event:ReturnType<typeof alertEvent>)=>Promise<void>;
  seal:(report:AnalysisReport)=>string;
  send:(device:PushSubscription,msg:Message)=>Promise<'sent'|'failed'|'expired'>;
  remove:(endpoint:string)=>Promise<unknown>;
}

async function scheduledReview(slot:Slot,claim:Claim,reading:Awaited<ReturnType<typeof scanMarket>>,
  {work,now,seal}:Watch) {
  const prefs=claim.preferences?.day===slot.day?claim.preferences:null;
  const plan=reading.data.dayPlan;
  if(!plan || plan.day!==slot.day || plan.blocked || prefs?.conflict || !(Date.parse(plan.expiresAt)>now())) return 'skipped';
  if(!await work('ai_begin')) return 'skipped';
  const start=Date.parse(marketTime(slot.day,9,30));
  const observations=(claim.observations??[]).filter(({at,price})=>Number.isFinite(price) && price>0 &&
    Date.parse(at)>=start && Date.parse(at)<Date.parse(reading.quote.at)).slice(0,2);
  const report=await reading.review(slot.day,observations).catch(()=>null);
  if(report && Number.isSafeInteger(report.cost) && report.cost>=0) reading.decision.costMicros=report.cost;
  // Someone may have changed the ledger or enabled privacy while the model was running.
  const latest=await reading.recheck().catch(()=>({masked:true,changed:true}));
  reading.masked ||= latest.masked;
  if(latest.changed) {
    reading.data.dayPlan=undefined;
    return 'changed';
  }
  const reviewed=report?.dayPlan;
  if(!report || !reviewed?.verdict) return 'failed';
  if(!(Date.parse(reviewed.expiresAt)>now())) return 'expired';
  const settings:Preferences={day:slot.day,asOf:reviewed.asOf,ai:true,risk:reviewed.risk,
    holdBuys:reviewed.verdict!=='consider',handledIds:[],conflict:false};
  // A completed veto takes effect on later scans even if the app is closed.
  reading.data.dayPlan=reviewed;
  const merged=await work('ai_finish',{sealed:seal(report),preferences:settings}) as Preferences|null;
  if(!merged) return 'failed';
  claim.preferences=merged;
  if(merged.verdictAt!==reviewed.asOf || !sameRisk(merged.risk,reviewed.risk) || merged.conflict) {
    reading.data.dayPlan=undefined;
    return 'changed';
  }
  reading.decision.model=report.model;
  reading.decision.reason=report.content.strategies[0].reason;
  return reviewed.verdict;
}

export async function runWatch(deps:Watch) {
  const {now,work,scan,send,remove}=deps;
  const claim=await work('claim') as Claim|null;
  if (!claim) return 401;
  const probe=claim.slot.startsWith('probe-');
  const slot=alertSlot(now());
  if (!probe && (!slot || claim.slot!==slot.day+' '+slot.key)) {
    await work('skipped');
    return 200;
  }
  const reading=await scan(claim.preferences).catch(()=>null);
  const observed=now();
  if(probe) {
    // The one-time installation check exercises the live quote and the free
    // preview, without saving a report, logging a price or listing devices.
    const streaming=await deps.streamCheck?.().catch(()=>({streamError:true}));
    await work('verified',{...streaming,preview:!!reading,model:false,push:false,aiEnabled:claim.aiEnabled,
      ...(reading?.orderFeed ? {ordersReady:reading.orderFeed.complete,minutesReady:!!reading.quote?.intraday && !!reading.qqq?.intraday}:{}),
      aiConfigured:modelConfigured(),paperReady:await deps.paperReady?.().catch(()=>false)});
    return 200;
  }
  if(!slot) return 200;
  const initial=summarize(slot,claim,reading,observed);
  if(initial.retry) { await work('retry'); return 200; }
  // Start the separate experiment on the claimed slot before a news review
  // can delay sampling. Only the public index ETF snapshot is shared.
  const q=reading?.qqq;
  const shortTask=deps.short?.({day:slot.day,slot:slot.key}).catch(()=>'failed');
  const experiment=deps.derivatives?.({day:slot.day,slot:slot.key,qqq:q?{at:q.at,price:q.price}:null})
    .catch(()=>'failed');
  const scheduled=claim.aiEnabled && isReviewSlot(slot);
  // A forced observation (no eligible buy in the free plan) must never
  // count as a discretionary AI veto on an independent paper account.
  const eligible=(reading?.data.research?.buyShares??0)>0;
  const outcome=scheduled ? reading && initial.price!==null
    ? await scheduledReview(slot,claim,reading,deps).catch(()=>'failed' as const) : 'skipped' : null;
  const verdict:Decision['verdict']=!outcome?'disabled':
    outcome==='changed'||outcome==='expired'?'unavailable':outcome;
  const decision:Decision|null=isReviewSlot(slot)?{
    at:new Date(now()).toISOString(),verdict,reason:reading?.decision?.reason??'',
    costMicros:reading?.decision?.costMicros,
    model:reading?.decision?.model??'',canceled:0,
    applied:eligible && (verdict==='avoid'||verdict==='observe'||verdict==='consider')
  }:null;
  const {message,price,hit,quoteAt}=scheduled?summarize(slot,claim,reading,now(),observed):initial;
  if(outcome && reading && !reading.masked) {
    const label={consider:'AI 已复核',observe:'AI 建议观察',avoid:'AI 建议暂缓',skipped:'AI 未运行',
      failed:'AI 未完成',changed:'计划有变',expired:'AI 报价已过期'}[outcome];
    message.title+=' · '+label;
  }
  const observation=price!==null && quoteAt?{quoteAt}:{};
  const devices=await work('record',{...message,price,at:slot.at,...observation}) as PushSubscription[]|null;
  if(!devices) { await Promise.all([experiment,shortTask]); return 200; }
  // Run on the same deduplicated ticket, even without a subscribed device.
  // Neither the price provider nor a simulation failure can block push delivery.
  const tracking=deps.track?.({day:slot.day,slot:slot.key,observed,now:now(),
    tqqq:reading?.quote,qqq:reading?.qqq,decision}).catch(()=>'failed');
  // Keep recording every slot, including unnotified ones. A failed scan cannot
  // turn a threshold-only subscription back into eight daily notifications.
  const rules=reading?.alerts ?? (!reading && deps.fallbackRules ? await deps.fallbackRules().catch(()=>null) : parseAlerts(undefined));
  const first=Date.parse(slot.at)===Date.parse(marketTime(slot.day,9,30+ALERT_MINUTES[0]));
  const notify=rules && shouldNotify(rules,hit,first,slot.close);
  const targets=notify?devices:[];
  const outcomes=await Promise.all(targets.map(async device=>{
    const outcome=await send(device,message).catch(()=>'failed' as const);
    if(outcome==='expired') await remove(device.endpoint).catch(()=>{});
    return outcome;
  }));
  const count=(type:string)=>outcomes.filter(x=>x===type).length;
  if(notify)await deps.record?.(alertEvent('scheduled',{...message,
    title:reading?.masked&&hit?message.title+' · '+hit:message.title},observed,outcomes)).catch(()=>{});
  const [paper,derivatives,short]=await Promise.all([tracking,experiment,shortTask]);
  await work('done',{preview:!!reading,quote:price!==null,...(outcome?{review:outcome}:{}),...(paper?{paper}:{}),
    ...(short?{short}:{}),...(derivatives?{derivatives}:{}),
    sent:count('sent'),failed:count('failed'),expired:count('expired')});
  return 200;
}

export async function marketWatch(token:string) {
  const owner=config().accountKey;
  return runWatch({
    now:Date.now,work:marketWork(owner,token),scan:scanMarket,send:sendMarketPush,
    record:event=>recordAlert(owner,event),
    fallbackRules:async()=>parseAlerts((await store('state_get'))?.state?.preferences?.alerts),
    seal:report=>sealReview(owner,report),
    ...scheduledPaper(owner),
    async streamCheck(){
      const stream=await cloudSchwab().stream(AbortSignal.timeout(18000));
      const reader=stream.getReader();
      const flags={quoteSubscription:false,orderSubscription:false,quoteReceived:false,liveTick:false};
      try {
        while(true) {
          const row=await reader.read();
          if(row.done) break;
          const event=JSON.parse(new TextDecoder().decode(row.value));
          if(event.type==='connected') {
            flags.quoteSubscription=event.quotes;
            flags.orderSubscription=event.orders;
          }
          if(event.type==='quote') {
            flags.quoteReceived=true;
            flags.liveTick ||= event.quote.realtime===true;
          }
          if(flags.quoteReceived && flags.orderSubscription && flags.liveTick) break;
        }
      } finally {await reader.cancel();}
      return flags;
    },
    paperReady:async()=>await paperStore(owner)('ready')===true,
    remove:target=>store('push',{op:'remove',owner,target,details:{}})
  });
}
