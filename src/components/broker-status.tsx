import {useState} from 'react';
import type {useSchwab} from '../hooks/use-schwab';
import {authorizationClock} from '../lib/account-risk';
import type {brokerPortfolio} from '../lib/broker-portfolio';
import {beijingTime} from '../lib/format';
import {Icon} from './ui';

type Props={
  broker:ReturnType<typeof brokerPortfolio>;
  schwab:ReturnType<typeof useSchwab>;
  home:boolean;
  openSettings:(id:string)=>void;
};

export function BrokerStatus({broker,schwab,home,openSettings}:Props){
  const [expanded,setExpanded]=useState(false);
  const {account,reason,block,mismatch}=broker;
  const {view,stream}=schwab;
  const auth=authorizationClock(view?.authorized);
  const needsAccount=mismatch || view?.status==='setup';
  const showStatus=home || !!block;
  const orders=account?.orders.length;
  const status=reason ? mismatch?'待对账':'同步异常' : '嘉信已对账';
  const orderSync=view?.status!=='connected'?'嘉信未连接':stream.orders?'订单推送已连接':'订单定时同步';
  const renewal=auth?.stage && (auth.hours<=0?'已到预计续期时间':'预计还剩 '+auth.hours+' 小时');
  if(!showStatus && !renewal)return null;
  return <section className="broker-status" aria-label="账户状态">
    {showStatus && <>
      <div className="broker-health">
        <button type="button" className={'health-label'+(reason?' warning':'')} aria-expanded={expanded}
          aria-controls="sync-details" onClick={()=>setExpanded(v=>!v)}>
          {status}<Icon name="chevron" size={13}/>
        </button>
        {home && <button type="button" className="broker-orders" onClick={()=>openSettings('broker-account')}>
          {orders===undefined?'查看连接':'未完成 '+orders+' 笔'}<Icon name="chevron" size={13}/>
        </button>}
        <button type="button" className="text-button" onClick={()=>openSettings(needsAccount?'broker-account':'risk-center')}>
          {mismatch?'查看对账详情':block&&!home?'计划暂停 · 查看原因':'风控中心'}<Icon name="chevron" size={13}/>
        </button>
      </div>
      <div id="sync-details" hidden={!expanded}>
        {view?.snapshot && <span>账户快照 {beijingTime(view.snapshot.at)} 北京</span>}
        <span>{orderSync}</span>
        {stream.activity && <span>最近订单动态 · {stream.activity.label} · {beijingTime(stream.activity.at)} 北京</span>}
      </div>
    </>}
    {(reason || renewal) && <div className="broker-alert" role="status">
      {reason && <div>{reason}</div>}
      {renewal && <div>嘉信授权{renewal}，请在电脑上重新授权。</div>}
    </div>}
  </section>;
}
