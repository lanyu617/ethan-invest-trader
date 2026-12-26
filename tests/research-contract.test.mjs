import test from 'node:test';
import assert from 'node:assert/strict';
import { isTradingDay, nextDay } from '../src/ai/market-session.ts';
import { labKeys } from '../src/ai/strategy-lab.ts';
import { parseResearchSnapshot, researchFresh } from '../src/research-contract.ts';
import { researchFixture } from './fixtures/research-snapshot.mjs';

// Reuse the deterministic series on a different set of trading days. Cutoff
// assertions below use fixed UTC instants, independent of the production clock.
function ending(day, computedAtUtc) {
  const snapshot = researchFixture();
  const dates = [];
  for (let d = day; dates.length < snapshot.window; d = nextDay(d, -1)) {
    if (isTradingDay(d)) dates.unshift(d);
  }
  for (const line of snapshot.series) {
    line.values.forEach((point, i) => { point[0] = dates[i]; });
  }
  return { ...snapshot, startDay: dates[0], asOfTradingDay: day, computedAtUtc };
}

function rejectMutations(changes) {
  const valid = researchFixture();
  for (const change of changes) {
    const value = structuredClone(valid);
    change(value);
    assert.throws(() => parseResearchSnapshot(value), undefined, String(change));
  }
}

test('all four independent cash replays survive a JSON round trip with six complete curves', () => {
  for (const days of [21, 63, 126, 252]) {
    const original = researchFixture(days);
    const value = parseResearchSnapshot(JSON.parse(JSON.stringify(original)));
    assert.deepEqual(value, original);
    assert.equal(value.window, days);
    assert.deepEqual(value.series.map(s => s.id), labKeys);
    for (const line of value.series) {
      assert.equal(line.values.length, days);
      assert.equal(line.values[0][0], value.startDay);
      assert.deepEqual(line.values.at(-1), [value.asOfTradingDay, line.equity]);
      assert.equal(line.periods.reduce((sum, p) => sum + p.n, 0), days / 21);
    }
  }
});

test('rejects unapproved keys at each level, missing keys, extra tuple columns and invalid envelopes', () => {
  for (const value of [undefined, null, [], 1, '21', {}, {snapshot:researchFixture()}]) {
    assert.throws(() => parseResearchSnapshot(value));
  }
  rejectMutations([
    s => s.rows = [],
    s => s.series[0].orders = [],
    s => s.series[0].periods[0].memo = 'extra',
    s => s.series[0].values[0].push(42),
    s => delete s.basis,
    s => delete s.series[0].exposurePct,
    s => delete s.series[0].periods[0].wins,
  ]);
});

test('only versioned historical, split-adjusted, cash-funded snapshots are accepted', () => {
  rejectMutations([
    s => s.schemaVersion = 2,
    s => s.modelVersion = '1.0.1',
    s => s.strategySet = 'teaching',
    s => s.kind = 'forward',
    s => s.origin = 'schwab',
    s => s.calendarVersion = 'unknown',
    s => s.basis = 'raw',
    s => s.window = 504,
    s => s.window = '21',
    s => s.inputHash = 'Z'.repeat(64),
    s => s.inputHash = 'a'.repeat(63),
    s => s.revision = 0,
    s => s.revision = 1.5,
    s => s.revision = 2147483648,
  ]);
});

test('rejects missing sessions, duplicate or reordered series, impossible dates and early computations', () => {
  rejectMutations([
    s => s.series.pop(),
    s => s.series.reverse(),
    s => s.series[1].id = s.series[0].id,
    s => s.asOfTradingDay = '2026-12-12',
    s => s.startDay = '2026-02-30',
    s => s.startDay = '2026-12-09',
    s => s.computedAtUtc = '2026-12-11T21:19:59.999Z',
    s => s.computedAtUtc = '2026-12-11T16:30:00-05:00',
    s => s.series[2].values.shift(),
    s => s.series[4].values[1][0] = s.series[4].values[0][0],
    s => s.series[0].values[0][0] = '2026-11-26',
  ]);
});

test('rejects non-finite, fractional-cent and implausible measures, including inconsistent return and drawdown', () => {
  rejectMutations([
    s => s.series[0].equity += 1,
    s => s.series[0].values[3][1] = 0,
    s => s.series[0].values[3][1] = Infinity,
    s => s.series[0].values[3][1] = 1e12 + 1,
    s => s.series[0].values[3][1] = 20.001,
    s => s.series[1].returnPct += 0.02,
    s => s.series[2].drawdownPct += 1,
    s => s.series[3].exposurePct = NaN,
    s => s.series[3].exposurePct = 110,
    s => s.series[4].trades = -1,
    s => s.series[4].trades = 0.5,
    s => s.series[4].trades = s.window + 1,
  ]);
});

test('regime counts and benchmarks must agree, with null measures for absent periods', () => {
  rejectMutations([
    s => s.series[0].periods.pop(),
    s => s.series[0].periods[0].name = 'unknown',
    s => s.series[1].periods.find(p => !p.n).strategy = 0,
    s => s.series[1].periods.find(p => p.n).strategy = null,
    s => s.series[1].periods.find(p => p.n).base += 1,
    s => s.series[1].periods.find(p => p.n).wins = 2,
    s => s.series[1].periods.find(p => p.n).n = 2,
    s => s.series.forEach(line => { line.periods.find(p => p.n).n = 2; }),
  ]);
});

test('Friday remains current through the weekend until Monday 16:20 New York time', () => {
  const friday = parseResearchSnapshot(researchFixture());
  for (const now of ['2026-12-11T21:30:00Z', '2026-12-12T23:00:00Z',
    '2026-12-13T23:00:00Z', '2026-12-14T21:19:59.999Z']) {
    assert.equal(researchFresh(friday, Date.parse(now)), true, now);
  }
  assert.equal(researchFresh(friday, Date.parse('2026-12-14T21:20:00Z')), false);
  assert.equal(researchFresh(friday, Date.parse('2026-12-11T21:26:59.999Z')), false);
  assert.equal(researchFresh(friday, NaN), false);
});

test('Thanksgiving advances no session and the shortened Friday changes over at exactly 13:20 ET', () => {
  const wed = parseResearchSnapshot(ending('2026-11-25', '2026-11-25T21:20:00.000Z'));
  const friday = ending('2026-11-27', '2026-11-27T18:20:00.000Z');
  const cutoff = Date.parse('2026-11-27T18:20:00Z');
  assert.equal(researchFresh(wed, Date.parse('2026-11-26T23:59:59Z')), true);
  assert.equal(researchFresh(wed, cutoff - 1), true);
  assert.equal(researchFresh(wed, cutoff), false);
  assert.throws(() => parseResearchSnapshot({...friday, computedAtUtc:'2026-11-27T18:19:59.999Z'}));
  assert.equal(researchFresh(parseResearchSnapshot(friday), cutoff), true);
  assert.equal(researchFresh(friday, Date.parse('2026-11-29T22:00:00Z')), true);
});
