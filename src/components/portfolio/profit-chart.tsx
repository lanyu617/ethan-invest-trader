'use client';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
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
  const marker = axisValue(last.n, true);
  const labelSize = Math.max(marker.length, ...ticks.map(t => t.label.length));
  const left = 5, right = width - Math.max(48, labelSize * 7 + 14);
  const start = curve[0]?.gapReason ? Date.parse(curve[0].day) : data[0].time;
  const end = curve.at(-1)?.gapReason ? Date.parse(curve.at(-1)!.day) : last.time;
  const duration = end - start;
  const x = (time: number) => duration ? left + (right - left) * (time - start) / duration : (left + right) / 2;
  const points = data.map(p => ({ ...p, x: x(p.time), y: y(p.n) }));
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
  return { points, top, bottom, left, right, ticks, dates, marker, line: segments.join(''), area: areas.join(''), singles };
}

export function ProfitChart({ curve, year, metric, label, compact, onReview }: ChartProps) {
  const host = useRef<HTMLDivElement>(null);
  const fill = useId();
  const [size, setSize] = useState({ width: 330, height: 180 });
  const [selected, setSelected] = useState<string | null>(null);
  const [pinned,pin]=useState<string|null>(null);
  const rate = metric === 'rate';
  const { width, height } = size;
  const chart = useMemo(() => chartLayout(curve, width, height, rate), [curve, width, height, rate]);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width >= 120 && height >= 100) setSize({ width, height });
    });
    observer.observe(host.current!);
    return () => observer.disconnect();
  }, []);
  if (!chart) return <div ref={host} className={styles.empty}>暂无收益数据<GapNotice curve={curve} onReview={onReview}/></div>;
  const { points, top, bottom, left, right, ticks, dates, marker } = chart;
  const last = points.at(-1)!;
  const chosen=selected??pinned;
  const index = chosen===null?-1:points.findIndex(p=>p.day===chosen);
  const active = points[index];
  const { usd, pct } = formatters(false);
  const value = (rate ? pct : usd)((active ?? last).n);
  const name = label ?? (year ? year + '年' : '') + '累计收益' + (rate ? '率' : '金额') + '曲线';

  function inspect(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - rect.left) * width / rect.width;
    let lo = 0, hi = points.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (x > (points[mid].x + points[mid + 1].x) / 2) lo = mid + 1;
      else hi = mid;
    }
    setSelected(points[lo].day);
    if(onReview&&(event.buttons||event.type==='pointerdown'))pin(points[lo].day);
  }
  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    const position = index < 0 ? points.length - 1 : index;
    const moves: Record<string, number> = { ArrowLeft: position - 1, ArrowDown: position - 1,
      ArrowUp: position + 1, ArrowRight: position + 1, Home: 0, End: points.length - 1 };
    if (event.key === 'Escape') {pin(null);setSelected(null);return;}
    if(onReview&&event.key==='Enter'){event.preventDefault();onReview(points[position].day);return;}
    if (!(event.key in moves)) return;
    event.preventDefault();
    const day=points[Math.max(0, Math.min(moves[event.key], points.length - 1))].day;
    setSelected(day);
    if(onReview)pin(day);
  }
  return <><div ref={host} className={compact ? styles.compact : styles.frame} role="slider" tabIndex={0}
    aria-label={name} aria-valuemin={1} aria-valuemax={points.length} aria-valuenow={index < 0 ? points.length : index + 1}
    aria-valuetext={pointLabel((active ?? last).day) + ' ' + value} onKeyDown={navigate} onBlur={() => setSelected(null)}
    onPointerDown={inspect} onPointerMove={inspect} onPointerCancel={() => {setSelected(null);pin(null);}}
    onPointerLeave={event => { if (event.pointerType !== 'touch') setSelected(null); }}>
    <svg className={`profit-chart ${styles.plot}`} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={name}>
      <defs><linearGradient id={fill} x1="0" y1={top} x2="0" y2={bottom} gradientUnits="userSpaceOnUse">
        <stop stopColor="currentColor" stopOpacity=".16"/><stop offset="1" stopColor="currentColor" stopOpacity=".01"/>
      </linearGradient></defs>
      {ticks.map(t => <g key={t.y}>
        <line x1={left} x2={right} y1={t.y} y2={t.y} stroke={t.zero ? '#d4d9e2' : '#edf0f5'}/>
        {Math.abs(t.y - last.y) > 18 && <text x={width - 5} y={t.y + 4} textAnchor="end">{t.label}</text>}
      </g>)}
      {dates.map((date, i) => <g key={date.x}>
        {i > 0 && i < dates.length - 1 && <line x1={date.x} x2={date.x} y1={top} y2={bottom} stroke="#f2f4f8"/>}
        <text x={date.x} y={height - 5} textAnchor={dates.length === 1 ? 'middle' : i === 0 ? 'start' : i === dates.length - 1 ? 'end' : 'middle'}>{date.label}</text>
      </g>)}
      {chart.line && <><path d={chart.area} fill={`url(#${fill})`}/>
        <path d={chart.line} stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" fill="none"/></>}
      {chart.singles.map(p => <circle key={p.day} cx={p.x} cy={p.y} r="2.6" fill="currentColor"/>)}
      <line x1={left} x2={right + 4} y1={last.y} y2={last.y} stroke="currentColor" strokeDasharray="3 3" opacity=".35"/>
      <circle cx={last.x} cy={last.y} r="4" fill="currentColor" stroke="white" strokeWidth="1.5"/>
      <rect x={right + 4} y={last.y - 10} width={width - right - 4} height="20" rx="3" fill="currentColor"/>
      <text className={styles.marker} x={(right + width + 4) / 2} y={last.y + 4} textAnchor="middle">{marker}</text>
      {active && <g>
        <path d={`M${active.x} ${top}V${bottom}M${left} ${active.y}H${right}`} stroke="#536174" strokeDasharray="4 4" fill="none"/>
        <circle cx={active.x} cy={active.y} r="4" fill="white" stroke="currentColor" strokeWidth="2"/>
      </g>}
    </svg>
    {active && <div className={styles.tooltip} style={active.x < right / 2 ? { right: width - right + 6 } : { left: 4 }}>
      <span>{pointLabel(active.day)}</span><strong>{value}</strong>
    </div>}
  </div>
  {onReview&&<div className={styles.drill}>
    <small>{pinned && points.some(p=>p.day===pinned)?'已选日期':'点选曲线查看某天'}</small>
    <button type="button" className="text-button" onClick={()=>onReview((active??last).day)}>
      {(active??last).day} · 查看明细 <span aria-hidden="true">›</span>
    </button>
  </div>}
  <GapNotice curve={curve} onReview={onReview}/></>;
}
