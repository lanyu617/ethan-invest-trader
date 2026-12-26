import { isTradingDay, nextDay } from '../../src/ai/market-session.ts';
import { labKeys, labStats, replay, marketPeriods } from '../../src/ai/strategy-lab.ts';

// Deterministic offline fixture. Never used by the application or migrations.
export function researchFixture(window = 21) {
  const rows = [];
  for (let day = '2026-12-11'; rows.length < window + 50; day = nextDay(day, -1)) {
    if (isTradingDay(day)) rows.unshift({ day, open: 50 + rows.length % 7, close: 53 + rows.length % 9 });
  }
  const points = replay(rows, window), stats = labStats(points);
  return {
    schemaVersion: 1, kind: 'historical', strategySet: 'tqqq-daily', modelVersion: '1.0.0', origin: 'cash',
    window, asOfTradingDay: '2026-12-11', startDay: points[0].day, computedAtUtc: '2026-12-11T21:30:00.000Z',
    revision: 1, inputHash: 'a'.repeat(64), calendarVersion: 'nyse-v1', basis: 'split-adjusted',
    series: labKeys.map(id => ({
      id, equity: stats[id].equity, returnPct: stats[id].gain, drawdownPct: stats[id].drawdown,
      trades: stats[id].trades, exposurePct: stats[id].exposure,
      periods: marketPeriods(points, id).map(g => g.n ? g : { ...g, base: null, strategy: null }),
      values: points.map(p => [p.day, p.equity[id]]),
    })),
  };
}
