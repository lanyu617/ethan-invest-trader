import {mergeDecisions} from '../ai/decision-memory';
import {isTradingDay} from '../ai/market-session';
import type {SavedPlan} from './execution-review';

type Layout={cards:string[];hidden:string[]};
export type DeviceCopy={layout:Layout;plans:SavedPlan[];decisions:ReturnType<typeof mergeDecisions>};
const cards=['summary','holdings','market','returns'];
const validTime=(s:unknown)=>typeof s==='string'&&Number.isFinite(Date.parse(s));
const validNumber=(n:unknown)=>n===undefined||Number.isFinite(n);
const bad=()=>{throw Error('本机资料格式不完整，已停止操作。');};
function check(data:DeviceCopy):DeviceCopy{
  const layout=data?.layout;
  if(!Array.isArray(layout?.cards)||!Array.isArray(layout.hidden)||layout.cards.length!==cards.length||
    !cards.every(k=>layout.cards.includes(k))||layout.hidden.some(k=>k==='summary'||!cards.includes(k)))return bad();
  if(!Array.isArray(data.plans)||data.plans.length>500||!Array.isArray(data.decisions))return bad();
  const decisions=mergeDecisions(data.decisions,[]);
  if(decisions.length!==data.decisions.length)return bad();
  const plans=data.plans.map(p=>{
    if(!p||!validTime(p.asOf)||!validTime(p.expiresAt)||typeof p.id!=='string'||!p.id||
      typeof p.day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(p.day)||!isTradingDay(p.day)||
      !validNumber(p.checkedAt)||typeof p.ai!=='boolean'||!Array.isArray(p.tickets))return bad();
    const tickets=p.tickets.map(t=>{
      if(!t||!['buy','sell'].includes(t.side)||!Number.isFinite(t.price)||!Number.isSafeInteger(t.shares))return bad();
      const c=t.check;
      if(c&&(!['filled','partial','unfilled','open','unknown','unmatched','ambiguous'].includes(c.state)||
        typeof c.label!=='string'||!validNumber(c.qty)||!validNumber(c.average)))return bad();
      return {side:t.side,price:t.price,shares:t.shares,check:c?{state:c.state,label:c.label,qty:c.qty,average:c.average}:undefined};
    });
    return {id:p.id,day:p.day,asOf:p.asOf,expiresAt:p.expiresAt,ai:p.ai,checkedAt:p.checkedAt,tickets};
  });
  return {layout:{cards:layout.cards,hidden:layout.hidden},plans,decisions};
}
function keys(owner:string,account:string){
  const scope=JSON.stringify([owner,account]);
  return {layout:'ethan-home-v1:'+owner,plans:'ethan-exec-v1:'+scope,decisions:'ethan-decisions-v1:'+scope};
}
export function readDevice(owner:string,account:string,storage:Storage=localStorage){
  const key=keys(owner,account);
  return check({
    layout:JSON.parse(storage.getItem(key.layout)??'null')??{cards,hidden:[]},
    plans:JSON.parse(storage.getItem(key.plans)??'[]'),
    decisions:JSON.parse(storage.getItem(key.decisions)??'[]'),
  });
}
export function mergeCopies(local:DeviceCopy,backup:DeviceCopy,layout:boolean){
  const all=new Map(local.plans.map(p=>[p.id,p]));
  for(const p of backup.plans){
    const existing=all.get(p.id);
    if(!existing||(existing.checkedAt??0)<(p.checkedAt??0))all.set(p.id,p);
  }
  const decisions=mergeDecisions(backup.decisions,local.decisions);
  if(all.size>500||new Set([...local.decisions,...backup.decisions].map(d=>d.id)).size>365)
    throw Error('合并将超出本机档案容量，已保留原记录。');
  return {layout:layout?backup.layout:local.layout,decisions,
    plans:[...all.values()].sort((a,b)=>Date.parse(b.asOf)-Date.parse(a.asOf))};
}
export function restoreDevice(owner:string,account:string,backup:DeviceCopy,layout:boolean,storage:Storage=localStorage){
  const names=keys(owner,account);
  const result=mergeCopies(readDevice(owner,account,storage),check(backup),layout);
  const undo: Array<()=>void>=[];
  try{
    for(const field of ['plans','decisions','layout'] as const){
      const key=names[field],prior=storage.getItem(key);
      storage.setItem(key,JSON.stringify(result[field]));
      undo.push(()=>prior===null?storage.removeItem(key):storage.setItem(key,prior));
    }
  }catch{
    for(const revert of undo.reverse())revert();
    throw Error('本机存储空间不足或不可用。');
  }
  return result;
}

const encoder=new TextEncoder();
async function passwordKey(password:string,salt:Uint8Array<ArrayBuffer>){
  if(password.length<10||password.length>256)throw Error('请使用 10 至 256 位备份密码。');
  const base=await crypto.subtle.importKey('raw',encoder.encode(password),'PBKDF2',false,['deriveKey']);
  return crypto.subtle.deriveKey({name:'PBKDF2',salt,iterations:600000,hash:'SHA-256'},base,
    {name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}
export async function sealDevice(data:DeviceCopy,password:string,account:string){
  const salt=crypto.getRandomValues(new Uint8Array(16)),iv=crypto.getRandomValues(new Uint8Array(12));
  const key=await passwordKey(password,salt);
  const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encoder.encode(account)},key,
    encoder.encode(JSON.stringify(check(data))));
  if(ciphertext.byteLength>1499900)throw Error('档案过大，无法备份。');
  const bytes=new Uint8Array(28+ciphertext.byteLength);
  bytes.set(salt);bytes.set(iv,16);bytes.set(new Uint8Array(ciphertext),28);
  let raw='';
  for(let i=0;i<bytes.length;i+=8192)raw+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return 'v1.'+btoa(raw);
}
export async function openDevice(envelope:string,password:string,account:string){
  try{
    if(!envelope.startsWith('v1.')||envelope.length>2_000_000)return bad();
    const raw=Uint8Array.from(atob(envelope.slice(3)),s=>s.charCodeAt(0));
    const key=await passwordKey(password,raw.slice(0,16));
    const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:raw.slice(16,28),additionalData:encoder.encode(account)},key,raw.slice(28));
    return check(JSON.parse(new TextDecoder().decode(plain)));
  }catch{throw Error('无法解密，请核对备份密码及当前账户。');}
}
