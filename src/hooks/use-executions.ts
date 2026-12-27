import {useEffect,useMemo,useState} from 'react';
import type {DayPlan} from '../ai/day-plan';
import type {BrokerAccount} from '../lib/broker-portfolio';
import {statsForPlans,updateArchive,type SavedPlan} from '../lib/execution-review';
import {isTradingDay} from '../ai/market-session';
import {useDeviceRevision} from './use-device-revision';

const empty:SavedPlan[]=[];
function read(key:string):SavedPlan[]{
  const items=JSON.parse(localStorage.getItem(key)??'[]');
  if(!Array.isArray(items)||!items.every(p=>p && typeof p.id==='string'&&typeof p.day==='string'&&isTradingDay(p.day)&&
    typeof p.asOf==='string'&&typeof p.expiresAt==='string'&&Array.isArray(p.tickets)&&p.tickets.every((t:SavedPlan['tickets'][number])=>
      t&&['buy','sell'].includes(t.side)&&Number.isFinite(t.price)&&Number.isSafeInteger(t.shares)&&
      (!t.check||typeof t.check.label==='string'))))throw Error('无法读取档案');
  return items;
}

export function useExecutions(user:string,account:BrokerAccount|undefined,plan?:DayPlan){
  const revision=useDeviceRevision();
  const ref=account?.id;
  const key=ref?'ethan-exec-v1:'+JSON.stringify([user,ref]):'';
  const [cache,setCache]=useState<{key:string;rows:SavedPlan[];warning?:string}>({key:'',rows:empty});
  useEffect(()=>{
    if(!ref||!account||!key){setCache({key:'',rows:empty});return;}
    let saved:SavedPlan[];
    try{saved=read(key);}catch{setCache({key,rows:empty,warning:'本机档案读取失败，已保留原始数据。'});return;}
    const feeds=[...(account.orderHistory??[]),...(account.orderFeed?[account.orderFeed]:[])];
    const rows=updateArchive(saved,plan,ref,feeds);
    try{
      const json=JSON.stringify(rows);
      if(json!==JSON.stringify(saved))localStorage.setItem(key,json);
      setCache({key,rows});
    }catch{setCache({key,rows,warning:'本机空间不足，最新核对结果尚未保存。'});}
  },[ref,account,key,plan,revision]);
  const rows=key&&key===cache.key?cache.rows:empty;
  const stats=useMemo(()=>statsForPlans(rows),[rows]);
  return {rows,stats,warning:cache.key===key?cache.warning:undefined};
}
