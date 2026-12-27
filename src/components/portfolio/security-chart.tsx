import { useMemo,useState,type KeyboardEvent,type PointerEvent } from 'react';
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
  const points=rows.map(p=>({...p,buy:fills(p.events,'buy'),sell:fills(p.events,'sell')}));
  const prices=points.flatMap(p=>[p.price,p.average,p.buy?.price,p.sell?.price].filter((n):n is number=>n!=null));
  const high=Math.max(...prices),low=Math.min(...prices);
  const most=Math.max(0,...points.map(p=>p.shares));
  const x=(i:number)=>points.length===1?500:1000*i/(points.length-1);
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
  const [picked,pick]=useState('');
  const chart=useMemo(()=>layout(series),[series]);
  const {points,x,y}=chart;
  if(!points.length)return <p className={style.note}>暂无估值记录。</p>;
  const active=points.findIndex(p=>p.day===picked);
  const index=active<0?points.length-1:active;
  const point=points[index];
  const label=[point.day,'股价 '+usd(point.price),'成本 '+usd(point.average),'持仓 '+qty(point.shares)+' 股'].join(' · ');
  function move(event:KeyboardEvent<HTMLDivElement>){
    const positions:Record<string,number>={ArrowLeft:index-1,ArrowDown:index-1,ArrowUp:index+1,ArrowRight:index+1,Home:0,End:points.length-1};
    if(event.key==='Enter'){onDay(point.day);return;}
    if(event.key==='Escape'){pick('');return;}
    if(!(event.key in positions))return;
    event.preventDefault();
    pick(points[Math.min(points.length-1,Math.max(0,positions[event.key]))].day);
  }
  function inspect(event:PointerEvent<HTMLDivElement>){
    const rect=event.currentTarget.getBoundingClientRect();
    const fraction=Math.max(0,Math.min(1,(event.clientX-rect.left)/rect.width));
    pick(points[Math.round(fraction*(points.length-1))].day);
  }
  return <div className={style.chart}>
    <div className={style.legend}>
      <span>股价 <b>{usd(point.price)}</b></span>
      <span>成本 <b>{usd(point.average)}</b></span>
      <span>持仓 <b>{qty(point.shares)} 股</b></span>
    </div>
    <div className={style.plot} role="slider" aria-label={symbol+' 股价与持仓走势'} tabIndex={0}
      aria-valuemin={1} aria-valuemax={points.length} aria-valuenow={index+1} aria-valuetext={label}
      onKeyDown={move} onPointerDown={inspect} onPointerMove={e=>{if(e.buttons)inspect(e);}}>
      <svg viewBox="0 0 1000 200" preserveAspectRatio="none" aria-hidden="true">
        {[10,75,140,196].map(level=><path key={level} d={'M0 '+level+' H1000'} stroke="var(--line)"/>)}
        {chart.price&&<path d={chart.price} stroke="var(--accent)" strokeWidth="2"/>}
        {chart.cost&&<path d={chart.cost} stroke="var(--amber)" strokeDasharray="4 3" strokeWidth="1.5"/>}
        <path d={chart.shares+'V196H0Z'} fill="var(--positive)" opacity=".1"/>
        <path d={chart.shares} stroke="var(--positive)" strokeWidth="1.5"/>
        <path d={'M'+x(index)+' 0V200'} stroke="var(--muted)" strokeDasharray="3 3"/>
      </svg>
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
    <div className={style.selected}>
      <button type="button" className="text-button" onClick={()=>onDay(point.day)}>{point.day} 美东 · 日历与笔记 ›</button>
      {point.buy&&<span>买 {qty(point.buy.shares)} 股 × {usd(point.buy.price)}</span>}
      {point.sell&&<span>卖 {qty(point.sell.shares)} 股 × {usd(point.sell.price)}</span>}
    </div>
    {notes[point.day]&&<p className={style.memo}>{notes[point.day]}</p>}
    <p className={style.note}>点选图表查看对应日期。成交标记按当日同方向成交均价绘制，价格与股数按当时口径显示。{points.some(p=>p.price===null)&&'缺少报价时股价线留空。'}</p>
  </div>;
}
