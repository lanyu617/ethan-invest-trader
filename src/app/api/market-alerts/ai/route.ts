import { session } from '../../../../../server/auth.mjs';
import { config, HttpError } from '../../../../../server/config.mjs';
import { body, endpoint, sameOrigin } from '@/server/http';
import { marketWork } from '@/server/market-watch';

export const runtime='nodejs';
export const dynamic='force-dynamic';

const handle=endpoint(async request=>{
  await session({headers:{cookie:request.headers.get('cookie')||''}});
  const work=marketWork(config().accountKey,null);
  let enabled:unknown;
  if(request.method==='GET') enabled=await work('ai_get');
  else {
    sameOrigin(request);
    const input=await body(request,128) as {enabled?:unknown};
    if(typeof input?.enabled!=='boolean') throw new HttpError(400,'请确认定时分析设置。');
    enabled=await work('ai_set',{enabled:input.enabled});
  }
  if(typeof enabled!=='boolean') throw new HttpError(503,'定时分析设置暂不可用。');
  return {enabled};
});
export {handle as GET,handle as POST};
