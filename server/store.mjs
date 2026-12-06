import fs from 'node:fs/promises';
import path from 'node:path';
import {config,HttpError} from './config.mjs';
import {localAiBudget} from './ai-local-budget.mjs';
let localQueue=Promise.resolve();
// Local disk is only for development. It is never used by Vercel functions.
async function localCall(action,args){
  const file=path.resolve(/* turbopackIgnore: true */ process.env.LOCAL_DATA_FILE||'.local-data/store.json');
  const root=path.resolve('.local-data');
  if(!file.startsWith(root+path.sep))throw new HttpError(503,'本地存储路径必须位于 .local-data 内。');
  const task=localQueue.then(async()=>{
    let db={state:null,version:0,sessions:{},attempts:{}};
    try{db=JSON.parse(await fs.readFile(/* turbopackIgnore: true */ file,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
    const now=Date.now();let result;
    for(const [key,s] of Object.entries(db.sessions))if(s.expires_at<=now)delete db.sessions[key];
    if(action==='login_attempt'){
      const bucket=db.attempts.login;
      if(!bucket||bucket.until<=now)db.attempts.login={count:1,until:now+15*60_000};
      else bucket.count++;
      result=db.attempts.login.count<=10;
    }else if(action==='session_create'){db.sessions[args.token_hash]={account_key:args.account_key,expires_at:args.expires_at};result=true;}
    else if(action==='session_get'){result=db.sessions[args.token_hash]??null;}
    else if(action==='session_delete'){delete db.sessions[args.token_hash];result=true;}
    else if(action==='state_get'){result={state:db.state,version:db.version};}
    else if(action==='state_save'){
      if(db.version!==args.expected_version)result=null;
      else{db.state=args.new_state;db.version++;result={state:db.state,version:db.version};}
    }else if(action.startsWith('ai_'))result=localAiBudget(db,action,args,now);
    else throw Error('Unknown storage action');
    await fs.mkdir(path.dirname(file),{recursive:true});
    await fs.writeFile(file+'.tmp',JSON.stringify(db),{mode:0o600});
    await fs.rename(file+'.tmp',file);
    return result;
  });
  localQueue=task.catch(()=>{});return task;
}
export async function store(action,args={}){
  if(process.env.NODE_ENV!=='production'&&config().local&&!process.env.SUPABASE_URL)return localCall(action,args);
  const url=process.env.SUPABASE_URL;const key=process.env.SUPABASE_SERVICE_ROLE_KEY;
  if(!url||!key)throw new HttpError(503,'云端存储尚未配置。');
  let parsed;try{parsed=new URL(url);}catch{throw new HttpError(503,'云端存储配置有误。');}
  if(parsed.protocol!=='https:')throw new HttpError(503,'云端存储必须使用 HTTPS。');
  try{
    const response=await fetch(new URL('/rest/v1/rpc/ethan_'+action,parsed),{
      method:'POST',cache:'no-store',headers:{apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json'},
      body:JSON.stringify(args),signal:AbortSignal.timeout(10000)
    });
    if(!response.ok){
      const error=await response.json().catch(()=>null);
      if(['PGRST202','PGRST205','42P01','42883'].includes(error?.code))throw new HttpError(503,'云端存储尚未初始化。');
      if(response.status===401||response.status===403)throw new HttpError(503,'云端存储凭据无效或权限不足。');
      throw new Error('Storage unavailable');
    }
    return await response.json();
  }catch(error){if(error instanceof HttpError)throw error;throw new HttpError(503,'云端暂时无法连接，请稍后重试。');}
}
