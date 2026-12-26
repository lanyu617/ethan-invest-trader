import { withQuote, type Prices } from '../lib/broker-portfolio';
import { minuteSlot } from '../ai/derivative-clock';
import { settlementDay } from '../ai/market-session';
import { newYorkDay, marketTime } from '../ai/market-clock.mjs';
import type { PaperTick } from '../ai/paper-engine';
import { schwabSource } from './broker-market';
import { recordDerivatives } from './derivative-performance';
import { fetchPaperBars, type PaperBar } from './paper-bars';
import { captureOrigin, ensureOrigin, readOrigin, satelliteMark, type OriginRecord } from './paper-origin';
import { snapshotOwner } from './paper-storage';
import { recordPerformance, type MinuteTick } from './performance';
import { cloudSchwab } from './schwab';
import { recordShort } from './short-performance';
import { minuteRegistration, deliverMinute } from './minute-alerts';
import { previousMarketClose } from '../lib/market-pages';
import { setTimeout as wait } from 'node:timers/promises';

type ReadBars=typeof fetchPaperBars;
function sharedBars(read:ReadBars) {
  const cache=new Map<string,{from:number;pending:Promise<PaperBar[]>}>();
  return (day:string,now:number,from=Date.parse(marketTime(day,9,30)))=>{
    const existing=cache.get(day);
    if(existing && existing.from<=from) return existing.pending;
    const pending=read(day,now,from);
    cache.set(day,{from,pending});
    return pending;
  };
}

const defaults={
  now:Date.now,readOrigin,ensureOrigin,short:recordShort,derivatives:recordDerivatives,paper:recordPerformance,
  feed:(symbols?:string[])=>cloudSchwab().feed(symbols),
};

function funding(record:OriginRecord,day:string){
  const {cash,at}=record.origin;
  const reserve=day<settlementDay(newYorkDay(Date.parse(at)))?record.seed.pending??0:0;
  return {initialCash:cash,reserve};
}

type Result=Promise<string>;
const safe=(task:Result)=>task.catch(()=>'failed');

// The worker never calls a model or places a broker order. Price crossings
// require a separate opt-in, a non-probe ticket and a fresh completed bar.
export async function runPaperMinute(owner:string,now:number,deps=defaults,token?:string,
  notifier={read:minuteRegistration,deliver:deliverMinute}) {
  const session=minuteSlot(now);
  if(!session) return {skipped:true};
  const {day,key:slot}=session, other=snapshotOwner(owner);
  const registration=token?notifier.read(owner,token).catch(()=>null):null;
  const minute={day,slot,minute:true};
  const short=safe(deps.short(owner,minute));
  const derivatives=safe(deps.derivatives(owner,{...minute,qqq:null}));
  let failed=false;
  let record=await deps.readOrigin(owner).catch(()=>{failed=true;return null;});
  const feed=await deps.feed(record?.origin.other.map(p=>p.symbol)).catch(()=>null);
  const observed=deps.now();
  const source=feed && schwabSource(feed,()=>observed);
  const prices:Prices=feed?.prices??{};
  const quote=(symbol:string)=>feed?.daily && prices[symbol]?.realtime && observed-Date.parse(prices[symbol].at)<=120000
    ? withQuote(null,prices[symbol],observed)??undefined:undefined;
  const tqqq=quote('TQQQ'),qqq=quote('QQQ');
  let daily:Promise<Pick<PaperTick,'tqqq'|'qqq'>>|undefined;
  const loadDaily=()=>daily??=Promise.all([
    tqqq && source?source.market({symbol:'TQQQ'}).catch(()=>tqqq):tqqq,
    qqq && source?source.market({symbol:'QQQ'}).catch(()=>qqq):qqq,
  ]).then(([tqqq,qqq])=>({tqqq,qqq}));
  const tick:MinuteTick={day,slot:'m-'+slot,observed,now:observed,tqqq,qqq,decision:null,loadDaily};
  const bars=sharedBars(async(d,at,from)=>{
    if(d!==day) return fetchPaperBars(d,at,from);
    const start=from??Date.parse(marketTime(day,9,30)), end=Math.min(at,Date.parse(session.end));
    if(!feed?.minutes || end-start<60000) return [];
    return feed.minutes('TQQQ',start,end);
  });
  const base=safe(deps.paper(owner,tick,undefined,bars));
  const checkCrossing=async()=>{
    const alerts=await registration;
    if(!alerts || !token || !feed?.minutes || !prices.TQQQ?.realtime)return;
    const open=Date.parse(marketTime(day,9,30));
    const from=Math.min(Math.floor(observed/60000)*60000,Date.parse(session.end))-60000;
    if(from<open || Math.floor(observed/60000)!==Math.floor(now/60000))return;
    // Join the books' in-flight request when possible without depending on
    // a successful simulation, a saved ledger or a slow secondary worker.
    await Promise.race([base,wait(700,undefined,{ref:false})]);
    const rows=await bars(day,observed,from);
    let prior=prices.TQQQ.close;
    if(alerts.rules.move!==null && (session.close || !prior)){
      const previous=previousMarketClose(open);
      const history=await feed.daily?.('TQQQ').catch(()=>null);
      prior=history?.findLast(b=>Date.parse(b.at)===previous)?.close??null;
    }
    await notifier.deliver(owner,token,alerts,observed,prices.TQQQ,rows,prior);
  };
  const notification=checkCrossing().catch(()=>undefined);
  if(!failed && !record && feed && !session.close){
    try {
      const candidate=captureOrigin(feed.view,feed.prices,observed);
      if(candidate) record=await deps.ensureOrigin(owner,candidate);
    } catch { failed=true; }
  }
  const unavailable=failed?'failed':'pending';
  const satellite=record && feed?satelliteMark(record.origin.other,feed.prices,observed):undefined;
  const input={...minute,...(record?funding(record,day):{})};
  const start=record;
  const [paper,portfolio,portfolioShort,portfolioDerivatives]=await Promise.all([
    base,
    start?safe(deps.paper(other,{...tick,satellite},undefined,bars,async()=>start.seed)):unavailable,
    record?safe(deps.short(other,input)):unavailable,
    record?safe(deps.derivatives(other,{...input,qqq:null})):unavailable,
    notification,
  ]);
  const status=(result:string,missing:boolean)=>missing && (result==='saved' || result==='waiting')?'partial':result;
  return {paper:status(paper,!tqqq),short:await short,derivatives:await derivatives,
    portfolio:status(portfolio,!tqqq || !satellite),portfolioShort,portfolioDerivatives};
}

// The existing alert slots remain the only source of short/derivative entries
// and AI verdicts. Never initialize the new book from an alert or a probe.
export function scheduledPaper(owner:string,deps=defaults) {
  const other=snapshotOwner(owner);
  let lookup:Promise<OriginRecord|null>|undefined;
  async function both(original:Result,copy:(record:OriginRecord)=>Result) {
    lookup??=deps.readOrigin(owner);
    const [result,secondary]=await Promise.all([safe(original),safe(lookup.then(r=>r?copy(r):'pending'))]);
    return secondary==='failed' && result==='saved'?'partial':result;
  }
  return {
    track(tick:PaperTick){
      const bars=sharedBars(fetchPaperBars);
      return both(deps.paper(owner,tick,undefined,bars),r=>Date.parse(r.origin.at)>tick.observed
        ?Promise.resolve('skipped'):deps.paper(other,tick,undefined,bars,async()=>r.seed));
    },
    short(input:Parameters<typeof recordShort>[1]){
      return both(deps.short(owner,input),r=>deps.short(other,{...input,...funding(r,input.day)}));
    },
    derivatives(input:Parameters<typeof recordDerivatives>[1]){
      return both(deps.derivatives(owner,input),r=>deps.derivatives(other,{...input,...funding(r,input.day)}));
    },
  };
}
