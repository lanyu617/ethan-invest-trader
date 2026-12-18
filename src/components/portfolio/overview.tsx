import { useMemo, useState } from 'react';
import { beijingDay, history, periods, profitPeaks, value } from '../../portfolio';
import { formatters } from '../../lib/format';
import { Icon } from '../ui';
import { LegacyNotice, Positions, signed, tone, type PortfolioProps } from './shared';
import type { BrokerAccount } from '../../lib/broker-portfolio';
import { ProfitChart } from './profit-chart';

const windows = [[30,'1月'],[90,'3月'],[365,'1年'],[0,'全部']] as const;
type Result = { amount:number|null; rate:number|null };

function ReturnRow({name,result,masked}:{name:string; result:Result; masked:boolean}) {
  return <tr><th scope="row">{name}</th>
    <td className={tone(result.amount,masked)}>{signed(result.amount,masked)}</td>
    <td className={tone(result.rate,masked)}>{signed(result.rate,masked,true)}</td>
  </tr>;
}

export function Overview({ state, market, onAction, quote, account, live, pending }: PortfolioProps & { pending?:string|null; account?:BrokerAccount; live?:React.ReactNode; quote: React.ReactNode }) {
  const masked=state.preferences.mask;
  const {usd}=formatters(masked);
  const [range,setRange]=useState(0);
  const [showBasis,setShowBasis]=useState(false);
  const stats=useMemo(()=>{
    const entries=state.ledger??[];
    const valuation=market??{price:0,at:'',source:'',marks:[],splits:state.ledgerSplits??[]};
    const b=value(entries,valuation,market?{at:market.at,price:market.price}:null);
    const points=history(entries,market);
    const peaks=profitPeaks(entries,valuation,points);
    // A completed sale can change the cumulative return after the last quote.
    const latest=entries.findLast(t=>t.kind==='sell'||t.kind==='dividend'||t.kind==='income');
    if (latest && b.total!==null && b.bought>0 && Date.parse(latest.at)>Date.parse(points.at(-1)?.at??'1970-01-01')) {
      const day=beijingDay(latest.at);
      if (points.at(-1)?.day===day) points.pop();
      points.push({...b,day,at:latest.at});
    }
    const daily=periods(points.slice(-2),'day',entries).at(-1);
    const curve=points.filter(p=>p.bought>0).map(p=>({day:p.day,n:p.total}));
    return {b,peaks,curve,daily:daily?.complete && b.bought>0 && b.total!==null?daily:null};
  },[state.ledger,state.ledgerSplits,market]);
  const {b,peaks,curve,daily}=stats;
  const held=b.positions.filter(p=>p.shares>0);
  const closedCost=b.bought-b.cost;
  const end=curve.at(-1)?.day;
  const visible=range && end ? curve.filter(p=>Date.parse(p.day)>Date.parse(end)-range*86400000) : curve;
  return <>
    <h1 className="visually-hidden">投资总览</h1>
    <LegacyNotice state={state}/>
    <div className="overview">
      <section className="card account-summary" aria-label="账户概况">
        <div className="balance-line">
          <div><div className="account-label">{account?'账户净值':'总资产'} <span>USD</span></div>
            <div className="value-big num">{usd(account ? account.liquidation : pending ? null : b.totalAssets)}</div>
          </div>
          {daily && <div className="daily-change">
            <div className="account-label">{daily.key.slice(5).replace('-','/')} 收益</div>
            <div className={`num ${tone(daily.pnl,masked)}`}>{signed(daily.pnl,masked)} {daily.rate!==null && <span>{signed(daily.rate,masked,true)}</span>}</div>
          </div>}
        </div>
        <div className="balance-detail">
          <div><small>持仓市值</small><strong className="num">{usd(account ? account.positions.every(p=>p.value!==null) ? account.positions.reduce((n,p)=>n+p.value!,0) : null : pending ? null : b.marketValue)}</strong></div>
          <div><small>现金余额</small><strong className="num">{usd(account ? account.cash : pending ? null : b.cash)}</strong></div>
        </div>
        {pending ? <p className="small">对账完成后显示收益和持仓成本。</p> : <>
        {b.cash===null && <p className="small">等待账户资金信息</p>}
        {b.cash!==null && b.cash<0 && <p className="small negative">现金余额为负，请核对入金记录</p>}
        <div className="curve-top">
          <div>
            <h2>累计收益</h2>
            <div className={`total-gain num ${tone(b.total,masked)}`}>{signed(b.total,masked)} {b.rate!==null && <span>{signed(b.rate,masked,true)}</span>}</div>
          </div>
          {!masked && curve.length>1 && <div className="range-picker" role="group" aria-label="收益曲线时间">
            {windows.map(([days,title])=><button key={days} onClick={()=>setRange(days)} aria-pressed={days===range}>{title}</button>)}
          </div>}
        </div>
        {!masked && (curve.length>1 ? <ProfitChart curve={visible} metric="amount" year="" label="累计收益走势" compact/> :
          visible.length===1?<p className="section-note">当前区间只有一天数据，累计两天后显示收益曲线。</p>:
          <div className="empty chart-empty"><Icon name="chart" size={32}/><p>{b.bought ? '等待持仓估值' : '还没有收益记录'}</p></div>)}
        </>}
      </section>
      <div className={'card market-card'+(!quote?' watchlist':'')}>
        {quote}
        {live}
        <button type="button" className="analysis-link" data-action="analysis" onClick={()=>onAction('analysis')}><Icon name="spark" size={17}/>查看 AI 分析<Icon name="chevron" size={16}/></button>
      </div>
      {!pending && <section className="card return-card">
        <div className="between">
          <h2>收益表现</h2>
          <button type="button" aria-label="收益计算方式" aria-expanded={showBasis} aria-controls="return-basis" className="icon-button quiet" onClick={()=>setShowBasis(!showBasis)}><Icon name="info" size={18}/></button>
        </div>
        <div className="basis" id="return-basis" hidden={!showBasis}>
          <p>浮盈率按持仓成本计算，成交收益率按已卖出部分的成本计算，均计入手续费。</p>
          <p>浮盈高点取自每日估值，成交高点按每笔卖出更新。金额和比率分别取最高值。</p>
          <p>累计收益含净分红和现金调账，收益率按累计买入支出计算。日收益率按期初市值加当日买入支出计算。</p>
        </div>
        <table className="returns-table num">
          <thead><tr><th scope="col">项目</th><th scope="col">金额</th><th scope="col">收益率</th></tr></thead>
          <tbody>
            <ReturnRow name="浮动盈亏" result={{amount:b.unrealized,rate:b.unrealized!==null && b.cost>0 ? b.unrealized/b.cost*100:null}} masked={masked}/>
            <ReturnRow name="已实现收益" result={{amount:b.realized,rate:closedCost>1e-7?b.realized/closedCost*100:null}} masked={masked}/>
            <ReturnRow name="累计最高浮盈" result={peaks.floating} masked={masked}/>
            <ReturnRow name="累计最高成交收益" result={peaks.realized} masked={masked}/>
          </tbody>
        </table>
      </section>}
    </div>
    {held.length>0 && <section className="card overview-holdings">
      <div className="between"><h2>当前持仓</h2>
        <button className="text-button" onClick={()=>onAction('holdings')}>成交记录<Icon name="chevron" size={15}/></button>
      </div>
      <Positions positions={held} masked={masked}/>
    </section>}
  </>;
}
