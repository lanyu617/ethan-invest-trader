'use client';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChartCursorControls, useChartCursor } from './chart-cursor';
import { formatters } from '../../lib/format';
import styles from './profit-chart.module.css';

export interface CurvePoint { day: string; n: number | null; gapReason?: string }
interface ChartProps { curve: CurvePoint[]; year?: string; metric: string; label?: string; compact?: boolean; onReview?:(day:string)=>void }
const et = new Intl.DateTimeFormat('zh-CN',{timeZone:'America/New_York',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const pointLabel = (day:string)=>day.includes('T')?et.format(Date.parse(day)):day;

function GapNotice({curve,onReview}:Pick<ChartProps,'curve'|'onReview'>) {
  const ranges:{start:string;end:string;reason:string}[]=[];
  let count=0;
  for(const [index,p] of curve.entries()){
    if(!p.gapReason)continue;
    count++;
    const previous=ranges.at(-1);
    if(previous && curve[index-1]?.gapReason===p.gapReason)previous.end=p.day;
    else ranges.push({start:p.day,end:p.day,reason:p.gapReason});
  }
  if(!count)return null;
  const text=({start,end,reason}:typeof ranges[number])=>
    (start===end?pointLabel(start):pointLabel(start)+' 至 '+pointLabel(end))+' · '+reason;
  const action=(day:string)=>onReview&&<button type="button" className={styles.inspect} onClick={()=>onReview(day)}>查看当日</button>;
  if(ranges.length===1)return <p className={styles.gaps}>估值缺口 · {text(ranges[0])} {action(ranges[0].start)}</p>;
  return <details className={styles.gaps}>
    <summary>估值缺口 · 共 {count} {curve[0].day.includes('T')?'分钟':'天'}，查看时间和原因</summary>
    {ranges.map(range=><div key={range.start}>{text(range)} {action(range.start)}</div>)}
  </details>;
}

const abbreviated = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 });
const dayMs = 86400000;

function chartLayout(curve: CurvePoint[], width: number, height: number, rate: boolean) {
  const data = curve.flatMap(({ day, n }, i) => {
    const time = Date.parse(day);
    return n !== null && Number.isFinite(n) && Number.isFinite(time) ? [{ day, time, n, i }] : [];
  });
  if (!data.length) return null;
  const min = Math.min(...data.map(p => p.n)), max = Math.max(...data.map(p => p.n));
  const span = Math.max(max - min, .04, max === min ? Math.abs(max) * .1 : 0);
  const floor = (max + min) / 2 - span * .58;
  const top = 12, bottom = height - 27;
  const y = (n: number) => bottom - (bottom - top) * (n - floor) / (span * 1.16);
  const rawStep = span / (height < 200 ? 3 : 4);
  const scale = 10 ** Math.floor(Math.log10(rawStep));
  const step = [1, 2, 2.5, 5, 10].reduce((a, b) => Math.abs(a - rawStep / scale) < Math.abs(b - rawStep / scale) ? a : b) * scale;
  // Keep distinct tick labels when a large balance moves in small increments.
  const unit = 1000 ** Math.floor(Math.log10(Math.max(1, Math.abs(min), Math.abs(max))) / 3);
  const axisValue = (v: number, exact = false) => {
    const value = Math.abs(v) >= 10000 && step >= unit / 100 ? abbreviated.format(v) :
      exact ? v.toFixed(2) : String(+v.toFixed(4));
    return value + (rate ? '%' : '');
  };
  const ticks = [];
  const first = Math.ceil(floor / step);
  const count = Math.floor((floor + span * 1.16) / step) - first + 1;
  for (let i = 0; i < count; i++) {
    const tick = (first + i) * step;
    ticks.push({ y: y(tick), label: axisValue(tick), zero: tick === 0 });
  }
  const last = data.at(-1)!;
  const labelSize = Math.max(axisValue(min,true).length,axisValue(max,true).length,...ticks.map(t => t.label.length));
  const left = 5, right = width - Math.max(48, labelSize * 7 + 14);
  const start = curve[0]?.gapReason ? Date.parse(curve[0].day) : data[0].time;
  const end = curve.at(-1)?.gapReason ? Date.parse(curve.at(-1)!.day) : last.time;
  const duration = end - start;
  const x = (time: number) => duration ? left + (right - left) * (time - start) / duration : (left + right) / 2;
  const points = data.map(p => ({ ...p, x: x(p.time), y: y(p.n) }));
  const targets=curve.flatMap(({day,n,gapReason})=>{
    const time=Date.parse(day);
    if(!Number.isFinite(time)||time<start||time>end)return [];
    const value=n!==null&&Number.isFinite(n)?n:null;
    return [{day,n:value,x:x(time),y:value===null?null:y(value),gapReason}];
  });
  const dates = [];
  const minutes=data[0].day.includes('T');
  const stepMs=minutes?60000:dayMs;
  const intervals = Math.min(Math.round(duration / stepMs), Math.max(1, Math.floor((right - left) / 65)));
  for (let i = 0; i <= intervals; i++) {
    const time = start + Math.round(duration / stepMs * i / (intervals || 1)) * stepMs;
    const date = new Date(time).toISOString();
    const label = minutes?et.format(time):duration > 365 * dayMs ? date.slice(0, 7) : date.slice(5, 10).replace('-', '/');
    dates.push({ x: x(time), label });
  }

  // Leave a break wherever an account valuation is missing.
  const segments: string[] = [], areas: string[] = [], singles = [];
  let from = 0;
  for (let i = 0; i < points.length; i++) {
    if (points[i + 1]?.i === points[i].i + 1) continue;
    if (from === i) singles.push(points[i]);
    else {
      const path = 'M' + points.slice(from, i + 1).map(p => p.x.toFixed(2) + ' ' + p.y.toFixed(2)).join('L');
      segments.push(path);
      areas.push(path + 'V' + bottom + 'H' + points[from].x + 'Z');
    }
    from = i + 1;
  }
  return { targets, top, bottom, left, right, ticks, dates, axisValue, line: segments.join(''), area: areas.join(''), singles };
}

export function ProfitChart({ curve, year, metric, label, compact, onReview }: ChartProps) {
  const host = useRef<HTMLDivElement>(null);
  const fill = useId();
  const [size, setSize] = useState({ width: 330, height: 180 });
  const rate = metric === 'rate';
  const { width, height } = size;
  const chart = useMemo(() => chartLayout(curve, width, height, rate), [curve, width, height, rate]);
  const cursor=useChartCursor(chart?.targets??[],width,onReview);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width >= 120 && height >= 100) setSize({ width, height });
    });
    observer.observe(host.current!);
    return () => observer.disconnect();
  }, []);
  if (!chart) return <div ref={host} className={styles.empty}>暂无收益数据<GapNotice curve={curve} onReview={onReview}/></div>;
  const { targets, top, bottom, left, right, ticks, dates, axisValue } = chart;
  const point=targets[cursor.index];
  const { usd, pct } = formatters(false);
  const value = point.n===null ? point.gapReason?'估值缺口':'暂无数据' : (rate ? pct : usd)(point.n);
  const date=pointLabel(point.day);
  const name = label ?? (year ? year + '年' : '') + '累计收益' + (rate ? '率' : '金额') + '曲线';
  return <><div ref={host} className={compact ? styles.compact : styles.frame} {...cursor.bindings}
    aria-label={name} aria-valuetext={[date,value,point.gapReason].filter(Boolean).join(' ')}>
    <svg className={`profit-chart ${styles.plot}`} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      <defs><linearGradient id={fill} x1="0" y1={top} x2="0" y2={bottom} gradientUnits="userSpaceOnUse">
        <stop stopColor="currentColor" stopOpacity=".16"/><stop offset="1" stopColor="currentColor" stopOpacity=".01"/>
      </linearGradient></defs>
      {ticks.map(t => <g key={t.y}>
        <line x1={left} x2={right} y1={t.y} y2={t.y} stroke={t.zero ? '#d4d9e2' : '#edf0f5'}/>
        {(point.y===null||Math.abs(t.y-point.y)>18) && <text x={width - 5} y={t.y + 4} textAnchor="end">{t.label}</text>}
      </g>)}
      {dates.map((date, i) => <g key={date.x}>
        {i > 0 && i < dates.length - 1 && <line x1={date.x} x2={date.x} y1={top} y2={bottom} stroke="#f2f4f8"/>}
        <text x={date.x} y={height - 5} textAnchor={dates.length === 1 ? 'middle' : i === 0 ? 'start' : i === dates.length - 1 ? 'end' : 'middle'}>{date.label}</text>
      </g>)}
      {chart.line && <><path d={chart.area} fill={`url(#${fill})`}/>
        <path d={chart.line} stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" fill="none"/></>}
      {chart.singles.map(p => <circle key={p.day} cx={p.x} cy={p.y} r="2.6" fill="currentColor"/>)}
      {cursor.active&&<line x1={point.x} x2={point.x} y1={top} y2={bottom}
        stroke={point.y===null?'var(--amber)':'currentColor'} strokeDasharray="4 3"/>}
      {point.y!==null&&point.n!==null&&<>
        <line x1={left} x2={right + 4} y1={point.y} y2={point.y} stroke="currentColor" strokeDasharray="3 3" opacity={cursor.active?.65:.35}/>
        {cursor.active&&<circle cx={point.x} cy={point.y} r="9" fill="currentColor" opacity=".16"/>}
        <circle cx={point.x} cy={point.y} r="4" fill="currentColor" stroke="white" strokeWidth="1.5"/>
        <rect x={right + 4} y={point.y - 10} width={width - right - 4} height="20" rx="4" fill="currentColor"/>
        <text className={styles.marker} x={(right + width + 4) / 2} y={point.y + 4} textAnchor="middle">{axisValue(point.n,true)}</text>
      </>}
    </svg>
    {cursor.active&&<div className={styles.tooltip} style={point.x < right / 2 ? { right: width - right + 6 } : { left: 4 }}>
      <span>{date} · 美东</span><strong>{value}</strong>
    </div>}
  </div>
  <ChartCursorControls cursor={cursor} label={name} date={date} onOpen={onReview&&(()=>onReview(point.day))}/>
  <GapNotice curve={curve} onReview={onReview}/></>;
}
