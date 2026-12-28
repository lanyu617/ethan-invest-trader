import {useEffect,useState} from 'react';
import {ProfitChart} from './portfolio/profit-chart';
import {tradingSession} from '../ai/market-session';
import {beijingTime,formatters} from '../lib/format';
import type {IntradayReturn} from '../server/intraday-return';

export function IntradayCurve({account,stamp}:{account:string;stamp?:number}){
  const [data,set]=useState<IntradayReturn>();
  const [error,message]=useState('');
  const [attempt,retry]=useState(0);
  const [choice,choose]=useState<{day:string;account:string;minutes:1|5}>();
  useEffect(()=>{
    const c=new AbortController();
    let loading=false;
    const load=async()=>{
      if(loading||document.hidden||c.signal.aborted)return;
      loading=true;
      try{
        const r=await fetch('/api/portfolio/intraday',{credentials:'same-origin',cache:'no-store',
          signal:AbortSignal.any([c.signal,AbortSignal.timeout(55000)])});
        const payload=await r.json();
        if(c.signal.aborted)return;
        if(!r.ok||payload.account!==account||!Array.isArray(payload.curve)||payload.at<(stamp??0))throw Error();
        set(payload);message('');
      }catch{if(!c.signal.aborted)message('分时数据暂不可用，请同步嘉信后重试。');}
      finally{loading=false;}
    };
    void load();
    const timer=setInterval(()=>{
      const now=Date.now(),session=tradingSession(now-120000);
      if(now>=Date.parse(session.start))void load();
    },60000);
    document.addEventListener('visibilitychange',load);
    return ()=>{c.abort();clearInterval(timer);document.removeEventListener('visibilitychange',load);};
  },[account,stamp,attempt]);
  if(error)return <p className="notice">{error}<button className="text-button" onClick={()=>retry(n=>n+1)}>重新读取</button></p>;
  if(!data||data.account!==account||data.at<(stamp??0))return <p className="section-note" role="status">正在计算持仓分时收益…</p>;
  const coarse=data.fiveMinuteCurve??[];
  const missing=data.curve.filter(p=>p.n===null).length;
  const coarseMissing=coarse.filter(p=>p.n===null).length;
  // Prefer the most detailed data unless a completed, denser five-minute
  // series is available. Ignore a single late print at the current edge.
  const sparse=coarse.length>=2 && data.curve.slice(0,-1).some(p=>p.n===null) &&
    coarseMissing*data.curve.length<missing*coarse.length;
  const selected=choice?.account===account && choice.day===data.day?choice.minutes:undefined;
  const minutes=coarse.length && (selected??(sparse?5:1))===5?5:1;
  const curve=minutes===5?coarse:data.curve;
  const last=curve.at(-1);
  const time=last && new Date(last.day).toLocaleTimeString('zh-CN',{timeZone:'America/New_York',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  return <>
    <div className="intraday-heading">
      <span>美东 {data.day} {time} · 较前收 {formatters(false).usd(last?.n)}</span>
      {coarse.length>0 && <div className="range-picker" role="group" aria-label="分时精度">
        {([1,5] as const).map(n=><button key={n} type="button" aria-pressed={minutes===n}
          onClick={()=>choose({day:data.day,account,minutes:n})}>{n} 分钟</button>)}
      </div>}
    </div>
    {minutes===5 && missing>0 && <p className="section-note">1 分钟行情缺 {missing} 个点。当前按已结束的 5 分钟区间收盘价估算。</p>}
    {data.baselineMissing?<p className="notice">前收估值缺失，暂时无法计算分时收益。</p>:!last?
      <p className="section-note">等待首个完整交易分钟。</p>:
      <ProfitChart key={data.day+'-'+minutes} curve={curve} metric="amount" label="持仓分时收益" compact/>}
    <p className="section-note">{minutes} 分钟收盘价估算 · 流水截至北京时间 {beijingTime(data.at)}。最新成交同步后会重新计算。</p>
  </>;
}
