import {useMemo} from 'react';
import {usePageState} from '../../hooks/use-page-state';
import {dayChanges} from '../../lib/overview-returns';
import type {Valuation} from '../../lib/portfolio-returns';
import type {Entry} from '../../portfolio';
import {formatters} from '../../lib/format';
import {Icon} from '../ui';
import {signed,tone} from './shared';
import css from './asset-changes.module.css';

export function AssetChanges({points,entries,onAction}:{points:Valuation[];entries:Entry[];onAction:(action:string)=>void}){
  const report=useMemo(()=>dayChanges(points,entries),[points,entries]);
  const [expandedDay,expand]=usePageState('overview.changesDay','');
  if(!report)return null;
  const {day,rows,pnl,neutral,fees,deposits,withdrawals,change}=report;
  const amount=(n:number|null)=><b className={tone(n,false)}>{signed(n,false)}</b>;
  return <details className={css.changes} open={expandedDay===day} onToggle={e=>expand(e.currentTarget.open?day:'')}>
    <summary>当日资产变化 <span>美东 {day.slice(5).replace('-','/')}</span><Icon name="chevron" size={14}/></summary>
    <div className={css.content}>
      {rows.map(row=><button type="button" className={css.line} key={row.symbol} data-inspect={'change-'+row.symbol} onClick={()=>onAction('security:'+row.symbol)}>
        <span>{row.symbol} <Icon name="chevron" size={12}/></span>{amount(row.pnl)}
      </button>)}
      {Math.abs(neutral)>=.005&&<div className={css.line}>分红、利息与调账{amount(neutral)}</div>}
      <div className={css.line}>当日净收益{amount(pnl)}</div>
      <div className={css.line}>入金 / 出金<span>{formatters(false).usd(deposits)} / {formatters(false).usd(withdrawals)}</span></div>
      <div className={css.line}>估算净值变化{amount(change)}</div>
      <small>截至日估值时点。净收益已计入费用 {formatters(false).usd(fees)}，净值变化另含出入金。</small>
      <button type="button" className="text-button" onClick={()=>onAction('calendar:'+day)}>查看当日流水和笔记 <Icon name="chevron" size={13}/></button>
    </div>
  </details>;
}
