import { shortHistory } from '@/server/short-performance';
import { cloudSchwab } from '@/server/schwab';
import { closedDays } from '@/ai/strategy-lab';
import { session } from '../../../../server/auth.mjs';
import { config, HttpError } from '../../../../server/config.mjs';
import { performanceDay, performanceHistory, summarizePerformance } from '@/server/performance';
import { derivativeDay, derivativeHistory, summarizeDerivatives } from '@/server/derivative-performance';
import { endpoint } from '@/server/http';
import { isTradingDay } from '@/ai/market-session';

export const runtime='nodejs';
export const dynamic='force-dynamic';

export const GET=endpoint(async request=>{
  await session({headers:{cookie:request.headers.get('cookie')||''}});
  const {accountKey,local}=config();
  const params=new URL(request.url).searchParams;
  const day=params.get('day');
  if(day!==null && !isTradingDay(day)) throw new HttpError(400,'请选择交易日。');
  const offline=local && !process.env.SUPABASE_URL;
  if(params.get('series')==='lab') {
    if(offline) throw new HttpError(409,'请先连接嘉信账户。');
    const rows=closedDays(await cloudSchwab().strategyBars(),Date.now()).slice(-2570);
    if(rows.length<71) throw new HttpError(503,'连续日线不足，暂时无法回测。');
    return {rows};
  }
  if(!day) {
    const empty={points:[],details:[]};
    const [funds,derivatives,short]=await Promise.all([
      offline?summarizePerformance(empty):performanceHistory(accountKey),
      offline?summarizeDerivatives(empty):derivativeHistory(accountKey).catch(()=>null),
      offline?empty:shortHistory(accountKey).catch(()=>null),
    ]);
    return {...funds,derivatives,short};
  }
  const data=offline?null:params.get('series')==='derivatives'
    ?await derivativeDay(accountKey,day):await performanceDay(accountKey,day);
  if(!data) throw new HttpError(404,'该交易日暂无模拟记录。');
  return data;
});
