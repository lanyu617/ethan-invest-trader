import type {WorkspaceModel} from '../hooks/use-workspace';
import {beijingTime} from '../lib/format';
import css from './workbench.module.css';

export function MarketRecovery({model}:{model:WorkspaceModel}){
  const {repairInfo:info,marketError,refreshing,retryMissing}=model;
  if(!info&&!marketError)return null;
  if(!marketError&&!info?.remaining.length)return info?.recovered?<p className="section-note" role="status">已恢复 {info.recovered} 只证券的行情。</p>:null;
  return <div className={'notice '+css.recovery}>
    <div role="status">{marketError||'部分行情待更新'}</div>
    {!!info?.remaining.length && <>
      <span>尚缺 {info.remaining.length} 只{info.recovered?' · 已恢复 '+info.recovered+' 只':''}</span>
      {!model.state.preferences.mask&&<div className={css.issues}>
        {info.remaining.map(({symbol,reason})=><div key={symbol}><b>{symbol}</b> · {reason}</div>)}
      </div>}
    </>}
    <div className={css.title}>
      <small>{info&&Number.isFinite(info.due)?'下次重试 '+beijingTime(info.due).split(' ').at(-1)+' 北京':''}</small>
      <button type="button" className="text-button" disabled={refreshing} onClick={()=>void retryMissing()}>{refreshing?'补取中…':'立即重试'}</button>
    </div>
  </div>;
}
