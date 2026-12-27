import { useMemo } from 'react';
import { reportHighlights } from '../../lib/portfolio-analytics';
import { formatters } from '../../lib/format';
import type { investmentReport } from '../../lib/portfolio-report';
import type { Valuation } from '../../lib/portfolio-returns';
import type { Entry } from '../../portfolio';
import { Figure, Gain } from './review-panels';
import { signed } from './shared';
import { ProfitChart } from './profit-chart';
import analysis from './analysis.module.css';
import review from './review.module.css';
import css from './portfolio-analytics.module.css';

type Report=NonNullable<ReturnType<typeof investmentReport>>;
type Highlight=ReturnType<typeof reportHighlights>['days']['high'];
const {usd}=formatters(false);

function Spotlight({title,row}:{title:string;row:Highlight}){
  return <Figure label={title+(row?' · '+row.key:'')}><Gain amount={row?.pnl??null}/></Figure>;
}

function heat(n:number|null,max:number){
  if(n===null||Math.abs(n)<.005)return;
  const weight=.09+.2*Math.sqrt(Math.abs(n)/max);
  return n>0?{background:'rgba(0,155,122,'+weight+')',color:'#005444'}:
    {background:'rgba(231,62,84,'+weight+')',color:'#962336'};
}

export function ReportHighlights({entries,points,report,period,onSelect,onReview}:{
  entries:Entry[];points:Valuation[];report:Report;period:string;onSelect:(value:string)=>void;onReview:(day:string)=>void;
}){
  const result=useMemo(()=>reportHighlights(entries,points,report,period),[entries,points,report,period]);
  const annual=period.length===4;
  const length=annual?12:new Date(Date.UTC(Number(period.slice(0,4)),Number(period.slice(5)),0)).getUTCDate();
  const offset=annual?0:new Date(period+'-01T00:00:00Z').getUTCDay();
  const heatmap=annual?'月度收益热力图':'每日收益热力图';
  const rows=new Map(result.cells.map(c=>[c.key,c.pnl]));
  return <div className={css.highlights}>
    <div className={analysis.heading}>
      <h3>{heatmap}</h3>
      {!annual&&<button className="text-button" type="button" onClick={()=>onSelect(period.slice(0,4))}>查看全年</button>}
    </div>
    <div className={annual?css.annual:css.daily} role="group" aria-label={heatmap}>
      {!annual&&['日','一','二','三','四','五','六'].map(label=><small key={label} aria-hidden="true">{label}</small>)}
      {Array.from({length:offset},(_,i)=><span key={i}/>)}
      {Array.from({length},(_,i)=>{
        const key=period+'-'+String(i+1).padStart(2,'0');
        const pnl=rows.get(key)??null;
        const text=pnl!==null?signed(pnl,false):rows.has(key)?'估值不全':'暂无估值';
        const label=key+' · '+text;
        return <button type="button" key={key} aria-label={label} title={label}
          disabled={!rows.has(key)} style={heat(pnl,result.maximum)}
          onClick={()=>annual?onSelect(key):onReview(key)}>
          {annual?<><span>{i+1} 月</span><b>{pnl!==null?text:rows.has(key)?'不完整':'—'}</b></>:
            <>{i+1}<span aria-hidden="true">{pnl===null?(rows.has(key)?'?':''):pnl>=.005?'+':pnl<=-.005?'−':'·'}</span></>}
        </button>;
      })}
    </div>
    <p className={analysis.note}>颜色越深，盈亏金额越大。{annual?'点选月份查看月报。':'点选日期查看明细，问号表示估值不全。'}</p>
    <div className={css.spots}>
      <Spotlight title="最佳交易日" row={result.days.high}/>
      <Spotlight title="最差交易日" row={result.days.low}/>
      <Spotlight title="最高个股盈亏" row={result.stocks.high}/>
      <Spotlight title="最低个股盈亏" row={result.stocks.low}/>
    </div>
    {(report.gaps>0||report.rows.some(r=>r.pnl===null))&&<p className={analysis.note}>排名仅比较可计算的交易日和证券。</p>}
    <details className={review.fold}>
      <summary>{annual?'年度':'月度'}资产变化 · 期末 {usd(report.lastAssets)}</summary>
      <p>资产净值包含出入金。收盘后沿用日估值，缺少持仓报价时保留缺口。</p>
      <ProfitChart compact metric="amount" curve={result.assets} label={period+' 资产净值变化'} onReview={onReview}/>
    </details>
  </div>;
}
