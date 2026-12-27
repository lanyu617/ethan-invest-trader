import {useEffect,useState} from 'react';
import {api} from '../lib/client-api';
import {beijingTime} from '../lib/format';
import {authorizationClock} from '../lib/account-risk';
import type {useSchwab} from '../hooks/use-schwab';
import type {WorkspaceModel} from '../hooks/use-workspace';
import type {MinuteStatus} from '../ai/performance-types';
import css from './workbench.module.css';
import {MarketRecovery} from './market-recovery';

type Health={local?:boolean;at:number;database:boolean|null;broker:boolean|null;minute:MinuteStatus|null;review:boolean|null};
const status=(v?:boolean|null)=>v==null?'未确认':v?'已启用':'未启用';
function Signal({label,value,warn}:{label:string;value:string;warn?:boolean}){
  return <div className={css.line}><span>{label}</span><b className={warn?css.warn:''}>{value}</b></div>;
}
export function DataHealth({schwab,model}:{schwab:ReturnType<typeof useSchwab>;model:WorkspaceModel}){
  const [data,set]=useState<Health>();
  const [attempt,retry]=useState(0);
  const [state,update]=useState('loading');
  useEffect(()=>{
    let ignore=false;
    update('loading');
    void api<Health>('trader-health').then(r=>{
      if(!ignore){set(r);update('ready');}
    }).catch(()=>{if(!ignore){set(undefined);update('failed');}});
    return ()=>{ignore=true;};
  },[attempt]);
  const auth=authorizationClock(schwab.view?.authorized);
  const snap=schwab.view?.snapshot;
  const at=snap?.at;
  const age=at?Math.floor((Date.now()-at)/60000):null;
  const account=snap?.accounts.length===1?snap.accounts[0]:undefined;
  const health=data?.minute;
  const cover=health?.coverage;
  const ok=!!account?.history&&!account.mismatch;
  const sync=schwab.view?.status==='connected'?data?.broker:schwab.view?false:null;
  return <section className={'card '+css.box} aria-label="数据健康中心">
    <div className={css.title}><h2>数据健康中心</h2>
      <button className="text-button" disabled={state==='loading'} onClick={()=>retry(n=>n+1)}>{state==='loading'?'检查中':'重新检查'}</button>
    </div>
    {state==='failed'&&<p role="alert">未能读取云端状态，请稍后重试。</p>}
    {data?.local?<p>本地测试环境，未连接云端任务。</p>:<>
      <Signal label="行情连接" value={schwab.stream.quotes?'实时连接':schwab.view?.status==='connected'?'轮询模式':'未连接'}/>
      <Signal label="日线" value={model.refreshing?'更新中':model.marketError?'部分缺失或读取失败':model.automaticMarket?.marks.length?'已载入':'等待读取'} warn={!!model.marketError}/>
      <MarketRecovery model={model}/>
      <Signal label="嘉信快照" value={age===null?'无快照':Math.max(0,age)+' 分钟前'} warn={age===null||age>=12}/>
      <Signal label="账户对账" value={ok?'已对平':'待核对'} warn={!ok}/>
      <Signal label="授权预计剩余" value={auth?Math.max(0,auth.hours)+' 小时':'未确认'} warn={!auth||!!auth.stage}/>
      <Signal label="模拟账本数据库" value={data?.database==null?'未确认':data.database?'可用':'未就绪'} warn={data?.database!==true}/>
      <Signal label="账户定时同步" value={status(sync)} warn={sync!==true}/>
      <Signal label="定时 AI 复核" value={status(data?.review)}/>
      <Signal label="分钟巡检" value={status(health?.enabled)} warn={!health?.enabled}/>
      {health?.at&&<Signal label="最近巡检" value={(health.status?{ok:'正常',partial:'部分缺失',failed:'失败'}[health.status]:'未确认')+' · '+beijingTime(health.at)} warn={health.status!=='ok'}/>}
      {cover&&<Signal label="巡检覆盖" value={cover.day+' · '+cover.completed+' / '+cover.expected} warn={cover.completed<cover.expected}/>}
      <p>{data?.at?'检查于北京时间 '+beijingTime(data.at)+'。':''}定时任务开关与最近运行结果分开显示。检查不会调用 AI 或执行交易。</p>
    </>}
  </section>;
}
