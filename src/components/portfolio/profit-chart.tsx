import { formatters } from '../../lib/format';
export interface CurvePoint { day: string; n: number | null }
export function ProfitChart({ curve, year, metric }: { curve: CurvePoint[]; year: string; metric: string }) {
  const usable = curve.filter((p): p is { day: string; n: number } => p.n !== null);
  if (!usable.length) return <div className="empty"><p>取得历史估值后显示曲线。</p></div>;
  const { usd, pct } = formatters(false); const format = metric === 'amount' ? usd : pct;
  const min = Math.min(0, ...usable.map(p => p.n)), max = Math.max(0, ...usable.map(p => p.n)), range = max - min || 1;
  const start = Date.parse(usable[0].day), end = Date.parse(usable.at(-1)!.day);
  const x = (day: string) => 20 + (Date.parse(day) - start) / Math.max(86400000, end - start) * 300;
  const y = (n: number) => 180 - (n - min) / range * 150;
  return <svg className="profit-chart" viewBox="0 0 340 210" role="img" aria-label={`${year}年累计收益${metric === 'amount' ? '金额' : '率'}曲线`}>
    <line x1="20" y1={y(0)} x2="320" y2={y(0)} stroke="currentColor" opacity=".2"/>
    <polyline points={usable.map(p => `${x(p.day)},${y(p.n)}`).join(' ')} fill="none" stroke="var(--accent)" strokeWidth="2.5"/>
    {usable.filter((_, i) => i % Math.max(1, Math.ceil(usable.length / 60)) === 0 || i === usable.length - 1).map(p => <circle key={p.day} cx={x(p.day)} cy={y(p.n)} r="3" fill="var(--accent)"><title>{p.day} {format(p.n)}</title></circle>)}
    <text x="20" y="15">{format(max)}</text><text x="20" y="205">{usable[0].day.slice(5)}</text><text x="280" y="205">{usable.at(-1)!.day.slice(5)}</text>
  </svg>;
}
