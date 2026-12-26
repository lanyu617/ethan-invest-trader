import {session} from '../../../../server/auth.mjs';
import {config} from '../../../../server/config.mjs';
import {store} from '../../../../server/store.mjs';
import {cloudSchwab} from '@/server/schwab';
import {minuteHealth} from '@/server/minute-health';
import {endpoint} from '@/server/http';

export const runtime='nodejs';
export const dynamic='force-dynamic';
export const GET=endpoint(async request=>{
  await session({headers:{cookie:request.headers.get('cookie')||''}});
  const {accountKey:owner,local}=config();
  if(local&&!process.env.SUPABASE_URL)return {local:true};
  const [database,broker,minute,review]=await Promise.all([
    store('performance',{op:'ready',owner,payload:{}}).then(Boolean).catch(()=>null),
    cloudSchwab().ready().then(Boolean).catch(()=>null),
    store('paper_minute',{op:'status',owner,token:null,payload:{}}).then(minuteHealth).catch(()=>null),
    store('market_work',{op:'ai_get',owner,token:null,payload:{}}).catch(()=>null),
  ]);
  return {at:Date.now(),database,broker,minute,review:typeof review==='boolean'?review:null};
});
