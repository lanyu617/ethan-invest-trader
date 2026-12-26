import {useEffect,useState} from 'react';
import {ProfitChart} from './portfolio/profit-chart';
import {tradingSession} from '../ai/market-session';
import {beijingTime,formatters} from '../lib/format';
import type {IntradayReturn} from '../server/intraday-return';

export function IntradayCurve({account,stamp}:{account:string;stamp?:number}){
  const [data,set]=useState<IntradayReturn>();
  const [error,message]=useState('');
  const [attempt,retry]=useState(0);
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
  const last=data.curve.at(-1);
  return <>
    <p className="section-note">美东 {data.day} · {data.complete?'常规时段':'已完成分钟'} · 较前收 {formatters(false).usd(last?.n)}</p>
    {data.baselineMissing?<p className="notice">前收估值缺失，暂时无法计算分时收益。</p>:!last?
      <p className="section-note">等待首个完整交易分钟。</p>:
      <ProfitChart curve={data.curve} metric="amount" label="持仓分时收益" compact/>}
    <p className="section-note">分钟收盘价估算 · 流水截至北京时间 {beijingTime(data.at)}。最新成交同步后会重新计算。</p>
  </>;
}
