import { labKeys, replay, type LabDay, type LabKey } from '../ai/strategy-lab';
import { parseResearchSnapshot, type ResearchSeries, type ResearchSnapshot } from '../research-contract';

const windows:readonly ResearchSnapshot['window'][]=[21,63,126,252];
export const supportsResearch=(days:number)=>windows.some(n=>n===days);

export const sourceReasons={
  long:'这个区间使用嘉信日线。',
  manual:'已选择嘉信日线，日期与研究快照可能不同。',
  aligned:'已按快照中的同一组交易日重算。数据源与复权方式可能不同，成交明细仅属于本次重算。',
  empty:'这个窗口暂无研究快照。',
  offline:'研究服务暂时不可用。',
  invalid:'研究快照未通过校验。',
};
export type DailyReason=keyof typeof sourceReasons;

// Keep summary-only results separate from replay points. A snapshot has no order book or fills.
function researchView(snapshot:ResearchSnapshot,status:'ready'|'stale') {
  const byKey=Object.fromEntries(snapshot.series.map(s=>[s.id,s])) as Record<LabKey,ResearchSeries>;
  const stats=Object.fromEntries(labKeys.map(key=>{
    const s=byKey[key];
    return [key,{equity:s.equity,gain:s.returnPct,drawdown:s.drawdownPct,trades:s.trades,exposure:s.exposurePct}];
  })) as Record<LabKey,{equity:number;gain:number;drawdown:number;trades:number;exposure:number}>;
  const points=byKey.passive.values.map(([day],index)=>{
    const equity=Object.fromEntries(labKeys.map(key=>{
      const [date,value]=byKey[key].values[index];
      if(date!==day) throw Error('Mismatched session');
      return [key,value];
    })) as Record<LabKey,number>;
    return {day,equity,incomplete:false,closed:true};
  });
  return {kind:'research' as const,status,snapshot,points,stats,byKey};
}

type SnapshotRead=
  | ReturnType<typeof researchView>
  | {kind:'unavailable';reason:'empty'|'offline'|'invalid'}
  | {kind:'unauthorized'};

export type HistoryResult=
  | SnapshotRead
  | {kind:'daily';reason:DailyReason;points:ReturnType<typeof replay>}
  | {kind:'short';reason:DailyReason;available:number}
  | {kind:'unaligned';reason:'manual'}
  | {kind:'failed';reason:DailyReason};

function get(path:string,signal:AbortSignal) {
  return fetch('/api/'+path,{
    method:'GET',credentials:'same-origin',cache:'no-store',redirect:'manual',
    signal:AbortSignal.any([signal,AbortSignal.timeout(15000)]),
  });
}
const denied=(response:Response)=>response.status===401 || response.status===403 ||
  response.type==='opaqueredirect' || response.redirected || (response.status>=300 && response.status<400);

async function readSnapshot(days:number,signal:AbortSignal):Promise<SnapshotRead> {
  signal.throwIfAborted();
  let reason:'offline'|'invalid'='offline';
  try {
    const response=await get('research/v1/latest?window='+days,signal);
    signal.throwIfAborted();
    if(denied(response)) return {kind:'unauthorized'};
    if(response.ok) {
      reason='invalid';
      const body=await response.json();
      signal.throwIfAborted();
      if(body?.status==='empty' && body.snapshot===null) return {kind:'unavailable',reason:'empty'};
      if(body?.status==='ready' || body?.status==='stale') {
        const snapshot=parseResearchSnapshot(body.snapshot);
        if(snapshot.window===days) return researchView(snapshot,body.status);
      }
    }
  } catch {
    signal.throwIfAborted();
  }
  return {kind:'unavailable',reason};
}

// Only the active cash-history view may start a request. A superseded request must
// never proceed to the broker-backed endpoint, even when its response is delayed.
export async function loadHistory(days:number,manual:boolean|readonly string[],signal:AbortSignal,
  onDaily:(reason:DailyReason)=>void):Promise<HistoryResult> {
  signal.throwIfAborted();
  let reason:DailyReason=manual?'manual':'long';
  if(!manual && supportsResearch(days)) {
    const result=await readSnapshot(days,signal);
    signal.throwIfAborted();
    if(result.kind!=='unavailable') return result;
    reason=result.reason;
  }
  signal.throwIfAborted();
  onDaily(reason);
  signal.throwIfAborted();
  try {
    const response=await get('performance?series=lab',signal);
    signal.throwIfAborted();
    if(denied(response)) return {kind:'unauthorized'};
    if(!response.ok) return {kind:'failed',reason};
    const {rows}:{rows:LabDay[]}=await response.json();
    signal.throwIfAborted();
    if(!Array.isArray(rows) || rows.length<71 || rows.length>2570 ||
      rows.some(r=>!/^\d{4}-\d{2}-\d{2}$/.test(r.day) || !Number.isFinite(r.open) ||
        !Number.isFinite(r.close) || r.open<=0 || r.close<=0)) return {kind:'failed',reason};
    const source=Array.isArray(manual)?rows.filter(row=>row.day<=manual.at(-1)):rows;
    const available=source.length-50;
    if(Array.isArray(manual)){
      if(manual.length!==days || days>available || source.slice(-days).some((r,i)=>r.day!==manual[i]))
        return {kind:'unaligned',reason:'manual'};
      reason='aligned';
    }
    if(days>available) return {kind:'short',reason,available};
    const points=replay(source,days===-1?available:days);
    return points.length?{kind:'daily',reason,points}:{kind:'failed',reason};
  } catch {
    signal.throwIfAborted();
    return {kind:'failed',reason};
  }
}

// Keep only identifiers of windows actually viewed in this mounted cash session.
// Publication times may differ within a batch, while all windows share a source hash.
export function viewedWindows() {
  const versions=new Map<number,string>();
  return {
    clear:()=>versions.clear(),
    record({window,asOfTradingDay,revision,inputHash,modelVersion}:ResearchSnapshot) {
      const version=[asOfTradingDay,revision,modelVersion,inputHash].join('/');
      versions.set(window,version);
      return [...versions].filter(([,v])=>v!==version).map(([days])=>days).sort((a,b)=>a-b);
    },
  };
}

// Resume only the current automatic window. A visibility event must never start
// a broker request, interrupt a manual replay or revive a superseded chart.
export function watchHistory(days:number,manual:boolean|readonly string[],signal:AbortSignal,
  onDaily:(reason:DailyReason)=>void,onResult:(value:HistoryResult)=>void,
  visibility:EventTarget & {readonly hidden:boolean}=document,page:EventTarget=window) {
  // Defer the first read so React's development cleanup can cancel it.
  queueMicrotask(async()=>{
    if(signal.aborted) return;
    let current:HistoryResult;
    try {
      current=await loadHistory(days,manual,signal,onDaily);
    } catch {
      if(signal.aborted) return;
      current={kind:'failed',reason:'offline'};
    }
    if(signal.aborted) return;
    onResult(current);
    if(manual || !supportsResearch(days) || current.kind==='unauthorized' || signal.aborted) return;
    let away=visibility.hidden;
    let reading=false;
    const hide=()=>{away=true;};
    const resume=async()=>{
      if(visibility.hidden){hide();return;}
      if(!away) return;
      // pageshow and visibilitychange can both fire for the same restoration.
      away=false;
      if(reading || signal.aborted || current.kind==='unauthorized') return;
      reading=true;
      try {
        const next=await readSnapshot(days,signal);
        if(signal.aborted) return;
        // Preserve a successful daily replay if Lab is still unavailable.
        // An auth failure always discards the chart regardless of source.
        current=next.kind==='unavailable' && current.kind==='daily'
          ?{...current,reason:next.reason}:next;
        onResult(current);
      } catch(error) {
        if(!signal.aborted) throw error;
      } finally {
        reading=false;
      }
    };
    visibility.addEventListener('visibilitychange',resume,{signal});
    page.addEventListener('pagehide',hide,{signal});
    page.addEventListener('pageshow',resume,{signal});
  });
}
