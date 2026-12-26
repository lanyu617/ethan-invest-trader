import type { LabKey } from './strategy-lab';

type Point = {
  day: string;
  equity: Record<LabKey, number>;
  incomplete: boolean;
  closed: boolean;
};
export type ReviewMetric = 'gain' | 'drawdown' | 'volatility';
export type ReviewSort = ReviewMetric | 'trades';
export type Summary = {
  gain: number;
  drawdown: number;
  volatility: number | null;
  worst: number;
  worstDay: string;
  underwater: number;
  positive: number;
};
const phases = ['急跌反弹', '上涨', '下跌', '震荡'] as const;
type Phase = typeof phases[number];
type Block = {
  phase: Phase;
  from: string;
  to: string;
  stats: Record<LabKey, Summary>;
};
const rate = (equity: number, base: number) => 100 * (equity / base - 1);

// Returns include the move from the previous block's final balance, or from
// opening cash on day one. Drawdown and underwater time restart at that balance.
function summarize(points: readonly Point[], key: LabKey, from: number, end: number, start: number): Summary {
  let peak = start, drawdown = 0, underwater = 0, below = 0, positive = 0;
  let previous = start, worst = Infinity, worstDay = '';
  let mean = 0, m2 = 0;
  for (let i = from; i < end; i++) {
    const { day, equity } = points[i];
    const value = equity[key];
    const daily = rate(value, previous);
    const diff = daily - mean;
    mean += diff / (i - from + 1);
    m2 += diff * (daily - mean);
    if (daily < worst) { worst = daily; worstDay = day; }
    if (daily > 0) positive++;
    peak = Math.max(peak, value);
    drawdown = Math.min(drawdown, rate(value, peak));
    below = value < peak ? below + 1 : 0;
    underwater = Math.max(underwater, below);
    previous = value;
  }
  const n = end - from;
  const volatility = n < 2 ? null : Math.sqrt(Math.max(0, m2) / (n - 1) * 252);
  return { gain: rate(previous, start), drawdown, volatility, worst, worstDay, underwater, positive };
}

// Both sources must provide the same complete, consecutive daily sample across
// the strategies. Missing closes must never be counted as flat observations.
export function historyReview(points: readonly Point[], keys: readonly LabKey[], initial: number,
  isSession: (day: string) => boolean) {
  if (!points.length || !Number.isFinite(initial) || initial <= 0 || !keys.includes('passive')) return null;
  let last: number | undefined;
  for (const point of points) {
    if (!point || !point.closed || point.incomplete || !isSession(point.day) ||
      !keys.every(k => Number.isFinite(point.equity?.[k]) && point.equity[k] > 0)) return null;
    const time = Date.parse(point.day);
    if (!Number.isFinite(time)) return null;
    if (last !== undefined) {
      if (time <= last || time - last > 31 * 86400000) return null;
      for (let t = last + 86400000; t < time; t += 86400000) {
        if (isSession(new Date(t).toISOString().slice(0, 10))) return null;
      }
    }
    last = time;
  }
  const span = (from: number, end: number) => Object.fromEntries(keys.map(key => [
    key, summarize(points, key, from, end, from > 0 ? points[from - 1].equity[key] : initial),
  ])) as Record<LabKey, Summary>;
  const whole = span(0, points.length);
  const blocks: Block[] = [];
  for (let end = points.length; end >= 21; end -= 21) {
    const from = end - 21;
    const start = from > 0 ? points[from - 1].equity.passive : initial;
    const finish = points[end - 1].equity.passive;
    const low = Math.min(...points.slice(from, end).map(p => p.equity.passive));
    const stats = span(from, end);
    const phase = low <= start * .9 && finish >= low * 1.1 ? phases[0] :
      stats.passive.gain >= 5 ? phases[1] : stats.passive.gain <= -5 ? phases[2] : phases[3];
    blocks.push({ phase, from: points[from].day, to: points[end - 1].day, stats });
  }
  const groups = phases.map(phase => {
    const samples = blocks.filter(row => row.phase === phase);
    function average(key: LabKey, metric: ReviewMetric): number | null {
      if (!samples.length) return null;
      let sum = 0;
      for (const block of samples) {
        const value = block.stats[key][metric];
        if (value === null) return null;
        sum += value;
      }
      return sum / samples.length;
    }
    return { phase, count: samples.length, average };
  });
  return { whole, blocks, groups, excluded: points.length % 21 };
}

export function historyRanks(keys: readonly LabKey[], summaries: Record<LabKey, Summary>,
  stats: Record<LabKey, { trades: number }>, sort: ReviewSort) {
  const items = keys.map(key => ({ key, score: sort === 'trades' ? stats[key].trades : summaries[key][sort], rank: 0 }));
  const descending = sort === 'gain' || sort === 'drawdown';
  items.sort((a, b) => {
    if (a.score === null || b.score === null) return Number(a.score === null) - Number(b.score === null);
    return descending ? b.score - a.score : a.score - b.score;
  });
  for (let i = 0; i < items.length; i++) {
    items[i].rank = i > 0 && items[i].score === items[i - 1].score ? items[i - 1].rank : i + 1;
  }
  return items;
}
