import {createHmac} from 'node:crypto';
import {session} from '../../../../server/auth.mjs';
import {HttpError} from '../../../../server/config.mjs';
import {store} from '../../../../server/store.mjs';
import {body,endpoint,sameOrigin} from '@/server/http';
import {cloudSchwab} from '@/server/schwab';

export const runtime='nodejs';
export const dynamic='force-dynamic';

export const POST=endpoint(async request=>{
  sameOrigin(request);
  await session({headers:{cookie:request.headers.get('cookie')??''}});
  const data=await body(request,2_001_000) as Record<string,unknown>|null;
  const action=data?.action, revision=data?.revision??null;
  if(!data||typeof action!=='string'||!['save','info','read','remove'].includes(action)||
    (revision!==null&&(typeof revision!=='string'||!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(revision)))||
    (action==='remove'&&!revision))throw new HttpError(400,'备份请求无效。');
  const contents=action==='save'?data.envelope:null;
  if(action==='save'&&(typeof contents!=='string'||contents.length>2_000_000||contents.length<60||
    !/^v1\.[A-Za-z0-9+/]+=*$/.test(contents)))throw new HttpError(400,'备份格式无效。');
  const service=cloudSchwab();
  const {account}=await service.sessionPortfolio();
  if(data.account!==account)throw new HttpError(409,'账户已变化，请重新同步。');
  const owner_key=createHmac('sha256',service.owner).update('device-copy:'+account).digest('hex');
  const result=await store('device_copy',{owner_key,action_name:action,expected:revision,contents});
  if(!result)throw new HttpError(409,'其他设备已更新备份，请重新检查。');
  return result;
});
