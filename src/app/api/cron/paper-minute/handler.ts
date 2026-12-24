import { minuteSlot } from '@/ai/derivative-clock';
import { marketTime, newYorkDay } from '@/ai/market-clock.mjs';
import { body } from '@/server/http';

type Worker={
  work:(op:string,payload?:object)=>Promise<unknown>;
  ready:()=>Promise<{paperReady:boolean;schwabReady:boolean}>;
  run:(now:number)=>Promise<Record<string,unknown>>;
};

const fields=['paper','short','derivatives','portfolio','portfolioShort','portfolioDerivatives'];
const states=new Set(['saved','duplicate','idle','skipped','waiting','pending','partial','stale','conflict','failed']);

// Don't persist any quotes, holdings, broker messages or other unexpected fields.
function summarize(data:Record<string,unknown>) {
  const summary:Record<string,string>={};
  for(const name of fields) {
    const value=data[name];
    summary[name]=typeof value==='string' && states.has(value)?value:'failed';
  }
  const values=Object.values(summary);
  const status=values.every(v=>v==='failed')?'failed':
    values.some(v=>['failed','partial','stale','conflict','pending'].includes(v))?'partial':'ok';
  return {status,summary};
}

async function dispatch({work,run,ready}:Worker,clock:()=>number) {
  const claim=await work('claim') as {slot:number|null}|null;
  if(!claim) return 401;
  const finish=async (status:string,payload={})=>
    await work(status,payload)===true && status!=='failed'?200:503;
  if(claim.slot===null) {
    const {paperReady,schwabReady}=await ready().catch(()=>({paperReady:false,schwabReady:false}));
    return finish(paperReady && schwabReady?'verified':'failed',{paperReady,schwabReady});
  }
  const now=clock();
  if(claim.slot!==Math.floor(now/60000)) return finish('skipped');
  if(!minuteSlot(now)) {
    return finish(now<Date.parse(marketTime(newYorkDay(now),9,30))?'skipped':'closed');
  }
  try {
    const {status,summary}=summarize(await run(now));
    return finish(status,summary);
  } catch {
    return finish('failed');
  }
}

export async function paperMinuteRequest(request:Request,bind:(token:string)=>Worker,clock=Date.now) {
  let status=401;
  const data=await body(request,128).catch(()=>null) as {ticket?:unknown}|null;
  if(typeof data?.ticket==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(data.ticket)) {
    try { status=await dispatch(bind(data.ticket),clock); }
    catch { status=503; }
  }
  return Response.json({ok:status===200},{status,headers:{'Cache-Control':'private, no-store'}});
}
