import type {WorkspaceModel} from '../hooks/use-workspace';
import {beijingTime} from '../lib/format';
import css from './workbench.module.css';

export function MarketRecovery({model,compact=false}:{model:WorkspaceModel;compact?:boolean}){
  const {repairInfo:info,marketError,refreshing,retryMissing}=model;
  if(!info&&!marketError)return null;
  if(!marketError&&!info?.remaining.length)return info?.recovered?<p className="section-note" role="status">已恢复 {info.recovered} 只证券的行情。</p>:null;
  const title=marketError||'部分行情待更新';
  const due=info&&Number.isFinite(info.due)?'下次重试 '+beijingTime(info.due).split(' ').at(-1)+' 北京':'';
  const retry=<button type="button" className="text-button" disabled={refreshing} onClick={()=>void retryMissing()}>{refreshing?'补取中…':'立即重试'}</button>;
  const count=info?.remaining.length?'尚缺 '+info.remaining.length+' 只'+(info.recovered?' · 已恢复 '+info.recovered+' 只':''):'';
  const issues=count && !model.state.preferences.mask && <div className={css.issues}>
    {info?.remaining.map(({symbol,reason})=><div key={symbol}><b>{symbol}</b> · {reason}</div>)}
  </div>;
  if(compact)return <div className={'notice '+css.compactRecovery}>
    <div className={css.retryLine}>
      <div role="status">{title}{due && <small>{due}</small>}</div>
      {retry}
    </div>
    {issues?<details><summary>{count} · 查看明细</summary>{issues}</details>:count}
  </div>;
  return <div className={'notice '+css.recovery}>
    <div role="status">{title}</div>
    {count && <span>{count}</span>}
    {issues}
    <div className={css.title}><small>{due}</small>{retry}</div>
  </div>;
}
