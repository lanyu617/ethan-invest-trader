import { session } from '../../../../server/auth.mjs';
import { config, HttpError } from '../../../../server/config.mjs';
import { body, endpoint, sameOrigin } from '@/server/http';
import { marketWork, type Preferences } from '@/server/market-watch';
import { openReview } from '@/server/scheduled-review';
import { validateRequest } from '@/server/ai';
import { newYorkDay } from '@/ai/market-clock.mjs';

export const runtime='nodejs';
export const dynamic='force-dynamic';

const handle=endpoint(async request=>{
  await session({headers:{cookie:request.headers.get('cookie')||''}});
  const owner=config().accountKey;
  const work=marketWork(owner,null);
  if(request.method==='GET') {
    const [recent,sync,scheduled]=await Promise.all([work('recent'),work('review') as Promise<{sealed?:string;verdictAt?:string}|null>,
      work('ai_get').catch(()=>null)]);
    return {recent,review:openReview(owner,newYorkDay(Date.now()),sync?.sealed),verdictAt:sync?.verdictAt,scheduled};
  }
  sameOrigin(request);
  const input=await body(request,8192) as Preferences & {removed?:string[]};
  const validIds=(ids:unknown)=>Array.isArray(ids) && ids.length<=180 &&
    ids.every(id=>typeof id==='string' && /^(buy|sell)-[0-9]{1,12}$/.test(id));
  if (input?.day!==newYorkDay(Date.now()) || typeof input.asOf!=='string' ||
    !Number.isFinite(Date.parse(input.asOf)) || newYorkDay(Date.parse(input.asOf))!==input.day ||
    Date.parse(input.asOf)>Date.now()+60000 || typeof input.conflict!=='boolean' || typeof input.holdBuys!=='boolean' || typeof input.ai!=='boolean' ||
    !validIds(input.handledIds) || !validIds(input.removed??[])) {
    throw new HttpError(400,'请更新当日计划后同步。');
  }
  const {risk}=validateRequest({mode:'short',preview:true,news:false,risk:input.risk,requestId:crypto.randomUUID()});
  const ok=await work('preferences',{day:input.day,asOf:new Date(input.asOf).toISOString(),risk,
    holdBuys:input.holdBuys,ai:input.ai,conflict:input.conflict,handledIds:input.handledIds,removed:input.removed??[]});
  return {ok};
});
export {handle as GET,handle as POST};
