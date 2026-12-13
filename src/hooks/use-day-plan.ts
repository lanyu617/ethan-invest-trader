'use client';

import { useEffect, useRef, useState } from 'react';
import { tradingSession } from '../ai/market-session';
import { matchOrders, updateChecklist, type Checklist, type DayPlan, type OrderMark } from '../ai/day-plan';
import type { DayOrder } from '../ai/day-orders';
import { DEFAULT_RISK_SETTINGS, type ResearchPreview, type RiskSettings } from '../ai/types';
import { api } from '../lib/client-api';

const storageKey=(owner:string)=>'ethan-day-v1:'+owner;
type Digest={at:string;title:string;body:string;tag:string};
function read(key:string):Checklist|null {
  const saved=localStorage.getItem(key);
  if (!saved) return null;
  const value=JSON.parse(saved);
  return value?.plan?.day && Array.isArray(value.plan.orders) && value.plan.risk && value.marked ? value : null;
}

export function savedDayRisk(owner:string) {
  try { return read(storageKey(owner))?.plan.risk??DEFAULT_RISK_SETTINGS; }
  catch { return DEFAULT_RISK_SETTINGS; }
}

export function useDayPlan(owner:string, enabled:boolean, busy:boolean, active:boolean, risk:RiskSettings) {
  const key=storageKey(owner);
  const [now,setNow]=useState(Date.now);
  const [list,setList]=useState<Checklist|null>(null);
  const [ready,setReady]=useState(false);
  const [warning,setWarning]=useState('');
  const [syncError,setSyncError]=useState(false);
  const [recent,setRecent]=useState<Digest[]>([]);
  const [auto,setAuto]=useState('');
  const current=useRef<Checklist|null>(null);
  const previousMarks=useRef<{day:string;ids:string[]}>({day:'',ids:[]});
  const attempt=useRef({day:'',at:0,count:0});
  const session=tradingSession(now);
  const start=Date.parse(session.start);
  const open=now>=start;
  const today=open && list?.plan.day===session.day?list:null;
  const checkOpening=ready && !busy && enabled && open && (active || now<start+2*3600000);

  // The server needs only order IDs and strategy limits to suppress duplicate reminders.
  // Keep the individual amounts, allocations and user-entered statuses on this device.
  useEffect(()=>{
    if(!today) return;
    let ignore=false;
    const {plan,marked}=today;
    const timer=setTimeout(()=>{
      const ids=Object.keys(marked);
      const previous=previousMarks.current;
      const removed=previous.day===plan.day?previous.ids.filter(id=>!marked[id]):[];
      previousMarks.current={day:plan.day,ids};
      void api<{ok:boolean}>('market-alerts','POST',{
        day:plan.day,asOf:plan.asOf,risk:plan.risk,handledIds:ids,removed,
        holdBuys:plan.verdict==='avoid'||plan.verdict==='observe',ai:!!plan.verdict,conflict:matchOrders(today).changed
      }).then(({ok})=>{if(!ignore) setSyncError(!ok);}).catch(()=>{
        if(!ignore) {previousMarks.current=previous;setSyncError(true);}
      });
    },250);
    return ()=>{clearTimeout(timer);ignore=true;};
  },[today]);

  useEffect(()=>{
    if(!active || !enabled) return;
    let ignore=false;
    const load=()=>{
      if(document.hidden) return;
      void api<{recent:Digest[]}>('market-alerts').then(data=>{
        if(!ignore && Array.isArray(data.recent)) setRecent(data.recent);
      }).catch(()=>{});
    };
    load();
    window.addEventListener('focus',load);
    const timer=window.setInterval(load,5*60000);
    return ()=>{ignore=true;clearInterval(timer);window.removeEventListener('focus',load);};
  },[active,enabled]);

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
  },[checkOpening,now,session.day,today,risk.maxPositionPct,risk.maxLossPct,risk.reserveCash]);

  return {session,now,open,today,mark,accept,warning,auto,recent,syncError,clear:()=>{
    attempt.current={day:session.day,at:Date.now(),count:10};
    change(()=>null);
  }};
}
