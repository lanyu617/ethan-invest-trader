import {useMemo} from 'react';
import {ChartCursorControls,useChartCursor} from './chart-cursor';
import type { securityHistory } from '../../lib/transaction-insights';
import { formatters } from '../../lib/format';
import type { Entry } from '../../portfolio';
import style from './security-detail.module.css';

type Series=ReturnType<typeof securityHistory>['series'];
const {usd,qty}=formatters(false);

function fills(events:Entry[],kind:'buy'|'sell'){
  let amount=0,shares=0;
  for(const e of events)if(e.kind===kind){
    amount+=e.price*e.shares;
    shares+=e.shares;
  }
  return shares?{shares,price:amount/shares}:null;
}

function layout(rows:Series){
  const x=(i:number)=>rows.length===1?500:1000*i/(rows.length-1);
  const points=rows.map((p,i)=>({...p,x:x(i),buy:fills(p.events,'buy'),sell:fills(p.events,'sell')}));
  const prices=points.flatMap(p=>[p.price,p.average,p.buy?.price,p.sell?.price].filter((n):n is number=>n!=null));
  const high=Math.max(...prices),low=Math.min(...prices);
  const most=Math.max(0,...points.map(p=>p.shares));
  const y=(v:number)=>high===low?75:10+(high-v)/(high-low)*130;
  let price='',cost='',shares='';
  for(const [i,p] of points.entries()){
    const prev=points[i-1];
    if(p.price!=null)price+=(prev?.price==null?'M':'L')+x(i)+' '+y(p.price)+'h0';
    if(p.average!=null)cost+=(prev?.average==null?'M'+x(i)+' ':'H'+x(i)+'V')+y(p.average)+'h0';
    else if(prev?.average!=null)cost+='H'+x(i);
    shares+=(i?'H'+x(i)+'V':'M0 ')+(196-32*p.shares/(most||1));
  }
  return {points,low,high,x,y,price,cost,shares:shares+'H1000',most};
}

export function SecurityChart({series,symbol,notes,onDay}:{series:Series;symbol:string;notes:Record<string,string>;onDay:(day:string)=>void}){
  const chart=useMemo(()=>layout(series),[series]);
  const {points,x,y}=chart;
  const cursor=useChartCursor(points,1000,onDay);
  if(!points.length)return <p className={style.note}>暂无估值记录。</p>;
  const point=points[cursor.index];
  const label=symbol+' 股价与持仓走势';
  const value=[point.day,'股价 '+usd(point.price),'成本 '+usd(point.average),'持仓 '+qty(point.shares)+' 股'].join(' · ');
  return <div className={style.chart}>
    <div className={style.legend}>
      <span>股价 <b>{usd(point.price)}</b></span>
      <span>成本 <b>{usd(point.average)}</b></span>
      <span>持仓 <b>{qty(point.shares)} 股</b></span>
    </div>
    <div className={style.plot} {...cursor.bindings} aria-label={label} aria-valuetext={value}>
      <svg viewBox="0 0 1000 200" preserveAspectRatio="none" aria-hidden="true">
        {[10,75,140,196].map(level=><path key={level} d={'M0 '+level+' H1000'} stroke="var(--line)"/>)}
        {chart.price&&<path d={chart.price} stroke="var(--accent)" strokeWidth="2"/>}
        {chart.cost&&<path d={chart.cost} stroke="var(--amber)" strokeDasharray="4 3" strokeWidth="1.5"/>}
        <path d={chart.shares+'V196H0Z'} fill="var(--positive)" opacity=".1"/>
        <path d={chart.shares} stroke="var(--positive)" strokeWidth="1.5"/>
        <path d={'M'+point.x+' 0V200'} stroke={cursor.active?'var(--accent)':'var(--muted)'} strokeDasharray="3 3"/>
      </svg>
      {cursor.active&&point.price!==null&&<i className={style.dot} style={{left:point.x/10+'%',top:y(point.price)/2+'%'}}/>}
      {cursor.active&&<span className={style.date} style={point.x>500?{left:0}:{right:'16%'}}>{point.day} 美东</span>}
      {points.map((p,i)=>p.buy||p.sell?<div key={p.day}>
        {p.buy&&<i className={style.buy} style={{left:x(i)/10+'%',top:y(p.buy.price)/2+'%'}}/>}
        {p.sell&&<i className={style.sell} style={{left:x(i)/10+'%',top:y(p.sell.price)/2+'%'}}/>}
      </div>:null)}
      {Number.isFinite(chart.high)&&<><small>{usd(chart.high)}</small>
        {chart.low!==chart.high&&<small>{usd(chart.low)}</small>}</>}
    </div>
    <div className={style.axis}><span>{points[0].day}</span><span>{points.length>1?points.at(-1)!.day:''}</span></div>
    <div className={style.markerKey}>
      <span><i className={style.buy}/>买入</span><span><i className={style.sell}/>卖出</span>
      <span>最多 {qty(chart.most)} 股</span>
    </div>
    <ChartCursorControls cursor={cursor} label={label} date={point.day} onOpen={()=>onDay(point.day)} action="日历与笔记"/>
    {(point.buy||point.sell)&&<div className={style.selected}>
      {point.buy&&<span>买 {qty(point.buy.shares)} 股 × {usd(point.buy.price)}</span>}
      {point.sell&&<span>卖 {qty(point.sell.shares)} 股 × {usd(point.sell.price)}</span>}
    </div>}
    {notes[point.day]&&<p className={style.memo}>{notes[point.day]}</p>}
    <p className={style.note}>轻触或横滑查看美东交易日。成交标记按当日同方向成交均价绘制，价格与股数按当时口径显示。{points.some(p=>p.price===null)&&'缺少报价时股价线留空。'}</p>
  </div>;
}
