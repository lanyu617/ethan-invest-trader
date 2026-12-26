import { isTradingDay, nextDay } from '../ai/market-session';
import { store } from '../../server/store.mjs';
import { fetchPaperBars, type PaperBar } from './paper-bars';
import { openPrivate, sealPrivate } from './scheduled-review';
import { protectedStore } from './paper-storage';
import {
  INITIAL, VERSION, byAccount, markClose, mergeMinutes, newSession, observe, settle, startPaper,
  type PaperDay, type PaperSeed, type PaperState, type PaperTick, type StoredDay,
} from '../ai/paper-engine';
import type { PaperDetail, PaperPoint, Performance } from '../ai/performance-types';

type RecordStore=(op:string,payload?:object)=>Promise<unknown>;
type History={points:PaperPoint[];details:PaperDetail[]};
export function paperStore(owner:string):RecordStore {
  return protectedStore(owner,(op,payload={})=>store('performance',{op,owner,payload}));
}

// The decision rationale is separately encrypted for both simulation families.
function readReason(owner:string,d:PaperDetail) {
  if(!d.decision?.reason) return d;
  const result=openPrivate(owner,'paper-'+d.day,d.decision.reason);
  return {...d,decision:{...d.decision,reason:typeof result==='string'?result:''}};
}
const money=(v:number)=>Math.round(v*100)/100;
export type Evaluation=ReturnType<typeof evaluateDecisions>;
export function evaluateDecisions({points,details}:History,difference:number) {
  let costs=0,known=0,missing=0,affected=0,matched=0;
  const horizons=[1,3,5].map(days=>({days,samples:0,impact:0}));
  const archive=new Map(details.map(d=>[d.day,d]));
  for(const [i,p] of points.entries()) {
    if(p.reviewCostMicros!=null) {costs+=p.reviewCostMicros; known++;}
    else if(p.reviewed) missing++;
    if(!p.closed || p.incomplete || !p.deferred || p.impact==null) continue;
    const detail=archive.get(p.day);
    const fills=p.canceledFills??detail?.orders.filter(o=>o.account==='ai' && o.status==='canceled')
      .reduce((v,o)=>o.ifKept?{shares:v.shares+o.shares,basis:v.basis+o.ifKept.price*o.shares+o.ifKept.fee,count:v.count+1}:v,
        {shares:0,basis:0,count:0});
    if(!fills?.count) continue;
    affected+=fills.count;
    matched++;
    let shares=fills.shares;
    for(let j=1;j<=5;j++){
      const mark=points[i+j];
      let day=nextDay(points[i+j-1].day);
      while(!isTradingDay(day)) day=nextDay(day);
      if(!mark?.closed || mark.incomplete || mark.day!==day || !mark.splitRatio) break;
      shares*=mark.splitRatio;
      const h=horizons.find(x=>x.days===j);
      if(h){h.samples++;h.impact=money(h.impact+fills.basis-shares*mark.price);}
    }
  }
  return {known,missing,cost:costs/1e6,net:difference-costs/1e6,affected,matched,horizons};
}

export function summarizePerformance({points,details}:History,initial=points[0]?.initial??INITIAL):Performance {
  const metrics=byAccount(key=>{
    let peak=initial,drawdownPct=0,trades=0,utilization=0;
    for(const p of points) {
      const equity=p.equity[key];
      peak=Math.max(peak,equity);
      drawdownPct=Math.min(drawdownPct,100*(equity/peak-1));
      trades+=p.trades[key];
      utilization+=p.utilization[key];
    }
    const equity=points.at(-1)?.equity[key]??initial;
    return {equity,returnPct:100*(equity/initial-1),drawdownPct,
      utilizationPct:points.length?utilization/points.length:0,trades};
  });
  const attribution={reviews:0,deferrals:0,avoided:0,missed:0,avoidedUsd:0,missedUsd:0,
    difference:money(metrics.ai.equity-metrics.rules.equity)};
  let gaps=0;
  for(const p of points) {
    if(p.reviewed) attribution.reviews++;
    if(p.deferred) attribution.deferrals++;
    if(p.incomplete) gaps++;
    if(!p.closed || p.incomplete || p.impact===null || !p.deferred) continue;
    if(p.impact>0) {attribution.avoided++;attribution.avoidedUsd+=p.impact;}
    if(p.impact<0) {attribution.missed++;attribution.missedUsd-=p.impact;}
  }
  attribution.avoidedUsd=money(attribution.avoidedUsd);
  attribution.missedUsd=money(attribution.missedUsd);
  return {points,details,metrics,attribution,evaluation:evaluateDecisions({points,details},attribution.difference),gaps,version:VERSION,initial};
}

export async function performanceHistory(owner:string,db=paperStore(owner)) {
  const {points,details}=await db('history') as History;
  return summarizePerformance({points,details:details.map(d=>readReason(owner,d))});
}

export async function performanceDay(owner:string,day:string,db=paperStore(owner)) {
  const item=await db('detail',{day}) as {detail:PaperDetail;bars:PaperBar[]}|null;
  return item?{detail:readReason(owner,item.detail),bars:item.bars}:null;
}

// Published minutes are immutable. Resume from the first hole, limiting
// retries for old, persistent holes to five-minute checks. At the bell, read
// the whole regular session once and let mergeMinutes repair remaining gaps.
function minuteCursor(frame:PaperDay,now:number) {
  const start=Date.parse(frame.start);
  if(now>=Date.parse(frame.end)) return start;
  let next=Date.parse(frame.from??frame.start);
  for(const bar of frame.bars) {
    if(Date.parse(bar.at)!==next) break;
    next+=60000;
  }
  const last=frame.bars.at(-1);
  if(last && now-next>5*60000 && Math.floor(now/60000)%5!==0) return Math.max(next,Date.parse(last.at)+60000);
  return next;
}

export type MinuteTick=PaperTick & {loadDaily?:()=>Promise<Pick<PaperTick,'tqqq'|'qqq'>>};

export async function recordPerformance(owner:string,input:MinuteTick,
  db=paperStore(owner),readBars=fetchPaperBars,getSeed?:()=>Promise<PaperSeed|null>) {
  const {loadDaily,...observation}=input;
  const {day,now,decision}=observation;
  const tick={...observation,decision:decision?{...decision,
    reason:decision.reason?sealPrivate(owner,'paper-'+day,decision.reason):''}:null};
  const cache=new Map<string,Promise<PaperBar[]>>();
  function bars(d:string,from?:number){
    if(from!==undefined && now-from<60000) return Promise.resolve([]);
    if(!cache.has(d)) cache.set(d,readBars(d,now,from).catch(()=>[]));
    return cache.get(d)!;
  }
  for(let attempt=0;attempt<3;attempt++) {
    const snapshot=await db('read') as {revision:number;state:PaperState|null};
    let state=snapshot.state;
    if(!state) {
      const seed=await getSeed?.();
      if(getSeed && (!seed || Date.parse(seed.at)>input.observed)) return 'waiting';
      state=startPaper(day,seed??undefined);
    }
    const prior=state.frame;
    if(prior.day>day || (prior.day===day && (prior.snapshots.some(s=>s.slot===tick.slot) ||
      (tick.slot==='10:30' && prior.decision)))) return 'duplicate';
    const days:StoredDay[]=[];
    const current=bars(day,prior.day===day?minuteCursor(prior,now):undefined);
    // After both sets of immutable signals are established, even a cold
    // worker only needs fresh quotes and the missing minute candles.
    if(loadDaily && (prior.day<day || !prior.signals.length || !prior.experiment || now>=Date.parse(prior.end))) {
      Object.assign(tick,await loadDaily());
    }
    if(prior.day<day) {
      // Reconcile a delayed close before the next day's sizing. After this
      // checkpoint the previous day is immutable, even if history is revised.
      const end=Date.parse(prior.end);
      if(prior.bars.length<(end-Date.parse(prior.from??prior.start))/60000) {
        mergeMinutes(prior,await bars(prior.day),end);
      }
      if(!prior.official) markClose(prior,tick.tqqq);
      if(Date.parse(prior.updated)<end) prior.updated=prior.end;
      const result=settle(state);
      if(result) days.push(result.row);
      const next=newSession(day,prior.day);
      next.splits=prior.splits;
      next.satellite=prior.satellite;
      if(!result) next.skippedDays++;
      state={...state,ledger:result?.ledger??state.ledger,frame:next,lab:result?.row.point.lab?.book??state.lab};
    }
    if(!observe(state,tick,await current)) return 'stale';
    const result=settle(state);
    if(result) days.push(result.row);
    if(await db('save',{revision:snapshot.revision,state,days})===true) {
      return !result?'waiting':result.row.point.incomplete?'partial':'saved';
    }
  }
  throw Error('Paper checkpoint conflict');
}
