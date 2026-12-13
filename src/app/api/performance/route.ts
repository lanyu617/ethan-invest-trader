import { session } from '../../../../server/auth.mjs';
import { config, HttpError } from '../../../../server/config.mjs';
import { performanceDay, performanceHistory, summarizePerformance } from '@/server/performance';
import { endpoint } from '@/server/http';
import { isTradingDay } from '@/ai/market-session';

export const runtime='nodejs';
export const dynamic='force-dynamic';

export const GET=endpoint(async request=>{
  await session({headers:{cookie:request.headers.get('cookie')||''}});
  const {accountKey,local}=config();
  const day=new URL(request.url).searchParams.get('day');
  if(day!==null && !isTradingDay(day)) throw new HttpError(400,'请选择交易日。');
  const offline=local && !process.env.SUPABASE_URL;
  if(!day) return offline?summarizePerformance({points:[],details:[]}):performanceHistory(accountKey);
  const data=offline?null:await performanceDay(accountKey,day);
  if(!data) throw new HttpError(404,'该交易日暂无模拟记录。');
  return data;
});
