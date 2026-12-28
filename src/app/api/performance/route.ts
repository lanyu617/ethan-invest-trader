import { store } from '../../../../server/store.mjs';
import { readOrigin, money } from '@/server/paper-origin';
import { snapshotOwner } from '@/server/paper-storage';
import { portfolioDetail, portfolioReport, derivativeDetail } from '@/server/paper-report';
import { minuteHealth } from '@/server/minute-health';
import { observationCoverage } from '@/server/observation-coverage';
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
  const snapshot=params.get('origin')==='schwab';
  if(params.has('origin') && !snapshot) throw new HttpError(400,'未知的模拟起点。');
  const owner=snapshot?snapshotOwner(accountKey):accountKey;
  if(day!==null && !isTradingDay(day)) throw new HttpError(400,'请选择交易日。');
  const offline=local && !process.env.SUPABASE_URL;
  if(params.get('series')==='lab') {
    if(snapshot) throw new HttpError(400,'持仓起点只提供创建后的跟踪记录。');
    if(offline) throw new HttpError(409,'请先连接嘉信账户。');
    const rows=closedDays(await cloudSchwab().strategyBars(),Date.now()).slice(-2570);
    if(rows.length<71) throw new HttpError(503,'连续日线不足，暂时无法回测。');
    return {rows};
  }
  const health=day || offline?null:store('paper_minute',{op:'status',owner:accountKey,token:null,payload:{}})
    .then(minuteHealth).catch(()=>null);
  const origin=snapshot && !offline?(await readOrigin(accountKey))?.origin:null;
  if(!day) {
    if(snapshot && !origin) return {pending:true,minute:await health};
    const empty={points:[],details:[]};
    const [funds,derivatives,short,minute]=await Promise.all([
      offline?summarizePerformance(empty):performanceHistory(owner),
      offline?summarizeDerivatives(empty):derivativeHistory(owner).catch(()=>null),
      offline?empty:shortHistory(owner).catch(()=>null),
      health,
    ]);
    const base={...funds,derivatives,short};
    return {...(origin?portfolioReport(base,origin):base),minute};
  }
  if(!offline && (!snapshot || origin)){
    if(params.get('series')==='derivatives'){
      const item=await derivativeDay(owner,day);
      if(item && params.get('coverage')==='1'){
        if(item.detail.day!==day) throw new HttpError(409,'记录日期不符。');
        return observationCoverage(item.detail,item.bars,async(start,end)=>
          (await cloudSchwab().markets()).minutes('QQQ',start,end));
      }
      if(item && !origin) return item;
      if(item && origin){
        const base=await performanceDay(owner,day);
        if(!base) throw new HttpError(409,'该日持仓估值尚不可用。');
        const stocks=money(portfolioDetail(base.detail,origin).equity.hold-origin.cash);
        return {...item,origin,detail:derivativeDetail(item.detail,stocks)};
      }
    } else {
      const item=await performanceDay(owner,day);
      if(item) return origin?{...item,origin,detail:portfolioDetail(item.detail,origin)}:item;
    }
  }
  throw new HttpError(404,'该交易日暂无模拟记录。');
});
