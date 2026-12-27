import type { PushSubscription } from 'web-push';
import { createHash } from 'node:crypto';
import { config } from '../../server/config.mjs';
import { store } from '../../server/store.mjs';
import { sendMarketPush } from './web-push';
import {alertEvent,recordAlert,type AlertMessage,type Outcome} from './alert-history';

export type Stage='day'|'soon'|'due';
export type Reminder=(stage:Stage,sent:string[])=>Promise<string[]>;

export async function deliver(stage:Stage,sent:string[],devices:PushSubscription[],send=sendMarketPush) {
  const body={
    day:'嘉信授权预计在 24 小时内到期，请在电脑上重新授权。',
    soon:'嘉信授权预计在 6 小时内到期，请及时重新授权。',
    due:'请检查嘉信授权状态，必要时在电脑上重新授权。',
  }[stage];
  const received=new Set(sent);
  await Promise.all(devices.map(async d=>{
    const key=stage+createHash('sha256').update(d.endpoint).digest('hex');
    if(received.has(key)) return;
    const result=await send(d,{title:'ETHAN · 嘉信授权提醒',body,tag:'schwab-authorization'});
    if(result==='sent'||result==='expired') received.add(key);
  }));
  return [...received];
}

export const remind:Reminder=async(stage,sent)=>{
  const owner=config().accountKey;
  const devices=await store('reminder_devices',{owner});
  const outcomes:Outcome[]=[];
  let message:AlertMessage|undefined;
  const at=Date.now();
  const result=await deliver(stage,sent,devices,async(device,payload)=>{
    message={...payload,tag:'authorization-'+stage+'-'+at};
    const outcome=await sendMarketPush(device,payload);
    outcomes.push(outcome);
    return outcome;
  });
  if(message)await recordAlert(owner,alertEvent('authorization',message,at,outcomes)).catch(()=>{});
  return result;
};
