import {session} from '../../server/auth.mjs';
import {config,HttpError} from '../../server/config.mjs';
import {store} from '../../server/store.mjs';
import {openPrivate,sealPrivate} from './scheduled-review';
import {endpoint} from './http';
import type {AlertEvent,AlertHistory} from '../lib/watch-alerts';

export type AlertMessage={tag:string;title:string;body:string};
export type Outcome='sent'|'expired'|'failed';
export function alertEvent(source:AlertEvent['source'],message:AlertMessage,at:number,outcomes:Outcome[]):AlertEvent {
  const count=(result:Outcome)=>outcomes.filter(o=>o===result).length;
  return {id:message.tag,at,source,title:message.title,body:message.body,
    sent:count('sent'),failed:count('failed'),expired:count('expired')};
}

export async function recordAlert(owner:string,event:AlertEvent) {
  // Never retain a subscription or a device endpoint in the history.
  await store('watch_alert',{owner,token:null,op:'record',payload:{
    id:event.id,sealed:sealPrivate(owner,'alert-event',event)
  }});
}
const unavailable:AlertHistory={events:[],enabled:false,lastSlot:null,available:false};

export const historyEndpoint=endpoint(async request=>{
  await session({headers:{cookie:request.headers.get('cookie')||''}});
  const {accountKey:owner,origin}=config();
  const source=request.headers.get('origin'),site=request.headers.get('sec-fetch-site');
  if((source!==null&&source!==origin)||(site&&site!=='same-origin'&&site!=='none'))throw new HttpError(403,'请从应用页面操作。');
  if(!process.env.SUPABASE_URL)return unavailable;
  const raw=await store('watch_alert',{owner,token:null,op:'history',payload:{}}) as
    {events:string[];enabled:boolean;lastSlot:number|null}|null;
  if(!raw||!Array.isArray(raw.events))return unavailable;
  const events=raw.events.flatMap(sealed=>{
    const item=openPrivate(owner,'alert-event',sealed) as AlertEvent|null;
    return item&&Number.isFinite(item.at)&&typeof item.id==='string'?[item]:[];
  });
  return {events,enabled:raw.enabled===true,lastSlot:raw.lastSlot,available:true};
});
