'use client';

import { useEffect, useRef, useState } from 'react';
import { heldIds, type OrderFeed } from '../ai/broker-orders';
import { tradingSession } from '../ai/market-session';
import { newYorkDay } from '../ai/market-clock.mjs';
import { matchOrders, updateChecklist, type Checklist, type DayPlan, type OrderMark } from '../ai/day-plan';
import type { DayOrder } from '../ai/day-orders';
import { DEFAULT_RISK_SETTINGS, type AnalysisReport, type ResearchPreview, type RiskSettings } from '../ai/types';
import { api } from '../lib/client-api';

const storageKey=(owner:string)=>'ethan-day-v1:'+owner;
type Digest={at:string;title:string;body:string;tag:string};
function read(key:string):Checklist|null {
  const saved=localStorage.getItem(key);
  if (!saved) return null;
  const value=JSON.parse(saved);
  return value?.plan?.day && Array.isArray(value.plan.orders) && value.plan.risk && value.marked ? value : null;
}

// Retain user limits separately when discarding pre-Schwab prices and orders.
export function retireLegacyPlan(owner:string) {
  const key = storageKey(owner);
  if (localStorage.getItem(key) === null) return;
  let prior: Checklist | null = null;
  try { prior = read(key); } catch { /* Discard unreadable legacy data. */ }
  if (prior?.plan.dataSource === 'schwab') return;
  if (prior?.plan.risk) {
    const { maxPositionPct, maxLossPct, reserveCash } = prior.plan.risk;
    localStorage.setItem(key+':risk',JSON.stringify({maxPositionPct,maxLossPct,reserveCash}));
  }
  localStorage.removeItem(key);
  localStorage.removeItem(key+':cleared');
  localStorage.removeItem('ethan-cleared-review:'+owner);
}

export function savedDayRisk(owner:string) {
  try { const key=storageKey(owner);
    return read(key)?.plan.risk ?? JSON.parse(localStorage.getItem(key+':risk') ?? 'null') ?? DEFAULT_RISK_SETTINGS; }
  catch { return DEFAULT_RISK_SETTINGS; }
}

export function useDayPlan(owner:string, enabled:boolean, busy:boolean, active:boolean, risk:RiskSettings, brokerOnly=false, orderFeed?:OrderFeed, accountRef?:string) {
  const key=storageKey(owner);
  const [now,setNow]=useState(Date.now);
  const [list,setList]=useState<Checklist|null>(null);
  const [ready,setReady]=useState(false);
  const [warning,setWarning]=useState('');
  const [syncError,setSyncError]=useState(false);
  const [recent,setRecent]=useState<Digest[]>([]);
  const [review,setReview]=useState<AnalysisReport|null>(null);
  const [verdictAt,setVerdictAt]=useState(0);
  const [checkedDay,setCheckedDay]=useState('');
  const [scheduled,setScheduled]=useState<boolean|null>(null);
  useEffect(()=>{
    const update=(e:Event)=>setScheduled((e as CustomEvent<boolean>).detail);
    window.addEventListener('ethan-review-schedule',update);
    return ()=>window.removeEventListener('ethan-review-schedule',update);
  },[]);
  const received=useRef('');
  const [auto,setAuto]=useState('');
  const current=useRef<Checklist|null>(null);
  const previousMarks=useRef<{day:string;ids:string[]}>({day:'',ids:[]});
  const attempt=useRef({day:'',at:0,count:0});
  const session=tradingSession(now);
  const start=Date.parse(session.start);
  const open=now>=start;
  const latestPlan=!brokerOnly || (accountRef && list?.plan.accountRef===accountRef)?list?.plan:undefined;
  const today=open && latestPlan?.day===session.day?list:null;
  const handled=brokerOnly && today?heldIds(today.plan,orderFeed,now).join(','):'';
  const superseded=!!today && verdictAt>=start && (!today.plan.verdict || Date.parse(today.plan.asOf)<verdictAt);
  const checkOpening=ready && checkedDay===session.day && !busy && enabled && (!brokerOnly || !!accountRef) && open && (active || now<start+2*3600000);

  useEffect(()=>{
    previousMarks.current={day:'',ids:[]};
    attempt.current={day:'',at:0,count:0};
    received.current='';
    setReview(null);setVerdictAt(0);setCheckedDay('');setAuto('');
  },[accountRef]);

  // The server needs only order IDs and strategy limits to suppress duplicate reminders.
  // Keep the individual amounts, allocations and user-entered statuses on this device.
  useEffect(()=>{
    if(!today || checkedDay!==today.plan.day || (brokerOnly && !orderFeed)) return;
    let ignore=false;
    const {plan,marked}=today;
    const timer=setTimeout(()=>{
      const ids=brokerOnly?(handled?handled.split(','):[]):Object.keys(marked);
      const previous=previousMarks.current;
      const removed=previous.day===plan.day?previous.ids.filter(id=>!marked[id]):[];
      previousMarks.current={day:plan.day,ids};
      void api<{ok:boolean}>('market-alerts','POST',{
        day:plan.day,asOf:plan.asOf,risk:plan.risk,handledIds:ids,removed,
        holdBuys:plan.verdict==='avoid'||plan.verdict==='observe',ai:!!plan.verdict,conflict:!brokerOnly && matchOrders(today).changed
      }).then(({ok})=>{if(!ignore) setSyncError(!ok);}).catch(()=>{
        if(!ignore) {previousMarks.current=previous;setSyncError(true);}
      });
    },250);
    return ()=>{clearTimeout(timer);ignore=true;};
  },[today,checkedDay,handled,brokerOnly,!!orderFeed]);

  useEffect(()=>{
    if(!enabled) {setCheckedDay('');return;}
    let ignore=false,loading=false;
    const load=async()=>{
      if(document.hidden || loading) return;
      loading=true;
      try {
        const data=await api<{recent:Digest[];review?:AnalysisReport|null;verdictAt?:string;scheduled?:boolean}>('market-alerts');
        if(ignore) return;
        if(typeof data.scheduled==='boolean') setScheduled(data.scheduled);
        if(Array.isArray(data.recent)) setRecent(data.recent);
        const report=data.review,plan=report?.dayPlan;
        if(brokerOnly && plan && (!accountRef || plan.accountRef!==accountRef)) return;
        const reviewedAt=Date.parse(data.verdictAt??'');
        if(Number.isFinite(reviewedAt)) setVerdictAt(prev=>Math.max(prev,reviewedAt));
        if(!report || !plan?.verdict || plan.day!==newYorkDay(Date.now()) || received.current===report.id) return;
        received.current=report.id;
        setReview(report);
        if(plan.day!==session.day || !open) return;
        try { if(localStorage.getItem(key+':cleared')===report.id) return; } catch { /* in-memory plan */ }
        // A newer rule-only snapshot cannot withdraw an AI hold. A newer manual AI can.
        change(prev=>{
          if(!prev || prev.plan.day!==plan.day) return updateChecklist(prev,plan);
          if(prev.plan.verdict && Date.parse(prev.plan.asOf)>=Date.parse(plan.asOf)) return prev;
          return {plan,marked:prev.marked};
        });
        setNow(Date.now());
        setAuto('');
      } catch { /* The local opening check remains available without reminders. */ }
      finally { loading=false;if(!ignore) setCheckedDay(session.day); }
    };
    void load();
    window.addEventListener('focus',load);
    window.addEventListener('pageshow',load);
    document.addEventListener('visibilitychange',load);
    const timer=window.setInterval(load,5*60000);
    return ()=>{
      ignore=true;clearInterval(timer);
      window.removeEventListener('focus',load);
      window.removeEventListener('pageshow',load);
      document.removeEventListener('visibilitychange',load);
    };
  },[active,enabled,session.day,open,key,brokerOnly,accountRef]);

  useEffect(()=>{
    function reload() {
      try { current.current=read(key); setList(current.current); }
      catch { setWarning('本机未能读取计划，请核对 Schwab 委托。'); }
      setReady(true);
    }
    reload();
    const sync=(e:StorageEvent)=>{if (!e.key || e.key===key) reload();};
    window.addEventListener('storage',sync);
    return ()=>window.removeEventListener('storage',sync);
  },[key]);

  // Wake at session boundaries even if midnight in Beijing has already passed.
  useEffect(()=>{
    const tick=()=>setNow(Date.now());
    const expiry=Date.parse(today?.plan.expiresAt??'');
    const next=Math.min(now+60000,open?Date.parse(session.end):start,expiry>now?expiry:Infinity);
    const timer=window.setTimeout(tick,Math.max(1,next-Date.now()));
    document.addEventListener('visibilitychange',tick);
    window.addEventListener('pageshow',tick);
    return ()=>{
      clearTimeout(timer);
      document.removeEventListener('visibilitychange',tick);
      window.removeEventListener('pageshow',tick);
    };
  },[now,start,open,session.end,today?.plan.expiresAt]);

  function change(edit:(prev:Checklist|null)=>Checklist|null) {
    let prev=current.current;
    try { prev=read(key)??prev; } catch { /* use the in-memory copy */ }
    if(brokerOnly && prev?.plan.accountRef!==accountRef) prev=null;
    const next=edit(prev);
    current.current=next;
    setList(next);
    try {
      if (next) localStorage.setItem(key,JSON.stringify(next));
      else localStorage.removeItem(key);
      setWarning('');
    } catch { setWarning('计划仅在本次打开期间保留。'); }
  }
  function accept(plan?:DayPlan) {
    setNow(Date.now());
    setAuto('');
    if (plan) change(prev=>updateChecklist(prev,plan));
  }
  function mark(order:DayOrder,status:OrderMark|'') {
    change(prev=>{
      if (!prev || prev.plan.id!==today?.plan.id || !open || Date.now()>=Date.parse(session.end)) return prev;
      const marked={...prev.marked};
      if (status) marked[order.id]={order,mark:status};
      else delete marked[order.id];
      return {...prev,marked};
    });
  }

  // A foreground opening check never purchases a model call. Manual analysis
  // supersedes it; its response cannot be replaced by a late automatic request.
  useEffect(()=>{
    if (!checkOpening || document.hidden || !navigator.onLine) return;
    if (today && (!today.plan.blocked || today.plan.verdict || !today.plan.reason?.match(/时段|报价|日线/))) return;
    const last=attempt.current;
    const count=last.day===session.day?last.count:0;
    if (count>=10 || (count && now-last.at<120000)) return;
    attempt.current={day:session.day,at:now,count:count+1};
    let ignore=false;
    let done=false;
    setAuto('正在核对开盘行情…');
    void api<ResearchPreview>('ai','POST',{mode:'preview',preview:true,requestId:crypto.randomUUID(),news:false,risk})
      .then(result=>{
        done=true;
        if (ignore) return;
        if (result.dayPlan) accept(result.dayPlan);
        else setAuto('等待常规时段的新报价');
      }).catch(()=>{done=true;if (!ignore) setAuto('行情暂不可用，可手动重试。');});
    return ()=>{ignore=true;if (!done) attempt.current=last;};
  },[checkOpening,now,session.day,today,risk.maxPositionPct,risk.maxLossPct,risk.reserveCash,accountRef]);

  return {session,brokerOnly,orderFeed,now,open,today,latestPlan,scheduled,mark,accept,warning,auto,recent,review,verdictAt,superseded,syncError,clear:()=>{
    attempt.current={day:session.day,at:Date.now(),count:10};
    try { if(review) localStorage.setItem(key+':cleared',review.id); } catch { /* in-memory plan */ }
    change(()=>null);
  }};
}
