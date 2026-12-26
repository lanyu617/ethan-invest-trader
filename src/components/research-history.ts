import { labKeys, replay, type LabDay, type LabKey } from '../ai/strategy-lab';
import { parseResearchSnapshot, type ResearchSeries, type ResearchSnapshot } from '../research-contract';

const windows:readonly ResearchSnapshot['window'][]=[21,63,126,252];
export const supportsResearch=(days:number)=>windows.some(n=>n===days);

export const sourceReasons={
  long:'这个窗口仅支持原版回测。',
  manual:'已切换到原版回测，日期与研究快照可能不同。',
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

export type HistoryResult=
  | ReturnType<typeof researchView>
  | {kind:'daily';reason:DailyReason;points:ReturnType<typeof replay>}
  | {kind:'short';reason:DailyReason;available:number}
  | {kind:'unaligned';reason:'manual'}
  | {kind:'failed';reason:DailyReason}
  | {kind:'unauthorized'};

function get(path:string,signal:AbortSignal) {
  return fetch('/api/'+path,{
    method:'GET',credentials:'same-origin',cache:'no-store',redirect:'manual',
    signal:AbortSignal.any([signal,AbortSignal.timeout(15000)]),
  });
}
const denied=(response:Response)=>response.status===401 || response.status===403 || response.type==='opaqueredirect';

// Only the active cash-history view may start a request. A superseded request must
// never proceed to the broker-backed endpoint, even when its response is delayed.
export async function loadHistory(days:number,manual:boolean|readonly string[],signal:AbortSignal,
  onDaily:(reason:DailyReason)=>void):Promise<HistoryResult> {
  signal.throwIfAborted();
  let reason:DailyReason=manual?'manual':'long';
  if(!manual && supportsResearch(days)) {
    reason='offline';
    try {
      const response=await get('research/v1/latest?window='+days,signal);
      if(denied(response)) return {kind:'unauthorized'};
      if(response.ok) {
        reason='invalid';
        const body=await response.json();
        signal.throwIfAborted();
        if(body?.status==='empty' && body.snapshot===null) reason='empty';
        if(body?.status==='ready' || body?.status==='stale') {
          const snapshot=parseResearchSnapshot(body.snapshot);
          if(snapshot.window===days) return researchView(snapshot,body.status);
        }
      }
    } catch {
      signal.throwIfAborted();
    }
  }
  signal.throwIfAborted();
  onDaily(reason);
  try {
    const response=await get('performance?series=lab',signal);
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
