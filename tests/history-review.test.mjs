import assert from 'node:assert/strict';
import test from 'node:test';
import { historyRanks, historyReview } from '../src/ai/history-review.ts';

const keys = ['passive','trend','breakout','dip','volatility','recovery'];
const weekday = day => new Date(day).getUTCDay() % 6 !== 0;
const date = ms => new Date(ms).toISOString().slice(0, 10);
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9);
const mapKeys = value => Object.fromEntries(keys.map(k => [k, value]));
const fixture = (n, value = 10000) => {
  const rows = [];
  for (let time = Date.parse('2026-03-02'); rows.length < n; time += 86400000) {
    if (weekday(date(time))) rows.push({ day: date(time), equity: mapKeys(value), closed: true, incomplete: false });
  }
  return rows;
};
const review = rows => historyReview(rows, keys, 10000, weekday);

test('收益含首日变化，按日样本标准差折算波动，未修复的最大回撤计到末日', () => {
  const points = fixture(3);
  points[0].equity.trend = 11000;
  points[1].equity.trend = points[2].equity.trend = 9900;
  const { whole, blocks, groups } = review(points);
  const a = whole.trend;
  close(a.gain, -1);
  close(a.drawdown, -10);
  close(a.volatility, Math.sqrt(252) * 10);
  close(a.worst, -10);
  assert.equal(a.worstDay, points[1].day);
  assert.equal(a.underwater, 2);
  assert.equal(a.positive, 1);
  assert.equal(whole.passive.volatility, 0);
  assert.equal(review(points.slice(0, 1)).whole.passive.volatility, null);
  assert.deepEqual(blocks, []);
  assert.equal(groups[0].average('trend','gain'), null);
});

test('每 21 日从前段末续算，开头不足整段只纳入全期。市况按长持归类', () => {
  const points = fixture(43);
  points[0].equity.passive = 11000;
  points[0].equity.trend = 12000;
  for (let i = 1; i <= 21; i++) {
    points[i].equity.passive = 11880;
    points[i].equity.trend = 12600;
  }
  for (let i = 22; i < points.length; i++) {
    points[i].equity.passive = 10800;
    points[i].equity.trend = 11340;
  }
  const { whole, blocks, excluded, groups } = review(points);
  assert.equal(excluded, 1);
  assert.equal(blocks[0].from, points[22].day);
  assert.equal(blocks[1].from, points[1].day);
  assert.deepEqual(blocks.map(b => b.phase), ['下跌','上涨']);
  close(whole.trend.gain, 13.4);
  close(blocks[0].stats.trend.gain, -10);
  close(blocks[0].stats.trend.drawdown, -10);
  close(blocks[1].stats.trend.gain, 5);
  assert.deepEqual(groups.map(g => g.count), [0,1,1,0]);
  close(groups[1].average('passive','gain'), 8);
  close(groups[2].average('trend','volatility'), Math.sqrt(12) * 10);
  assert.equal(groups[0].average('trend','volatility'), null);
});

test('先跌后升优先于上涨，分组回报是逐段平均值，波动和回撤也是逐段再平均', () => {
  const points = fixture(42);
  points[0].equity.passive = 8900;
  points[20].equity.passive = 10600;
  points[21].equity.passive = 8500;
  points[41].equity.passive = 11300;
  points[20].equity.dip = 12000;
  points[41].equity.dip = 10800;
  const { groups, blocks } = review(points);
  assert.equal(groups[0].count, 2);
  close(groups[0].average('dip','gain'), 5);
  for (const metric of ['volatility','drawdown']) {
    close(groups[0].average('dip',metric), (blocks[0].stats.dip[metric] + blocks[1].stats.dip[metric]) / 2);
  }
});

test('缺失交易日、重复、盘中、空档和坏值均不可比较，休市日允许跳过', () => {
  const rows = fixture(22);
  for (const modified of [
    [], rows.toSpliced(5,1), rows.with(2, rows[1]), rows.toReversed(),
    rows.with(2,{...rows[2],incomplete:true}), rows.with(2,{...rows[2],closed:false}),
    ...[undefined,0,-1,Infinity,NaN].map(trend => rows.with(1,{...rows[1],equity:{...rows[1].equity,trend}})),
  ]) assert.equal(review(modified),null);
  const holiday = rows[5].day;
  assert.ok(historyReview(rows.toSpliced(5,1),keys,10000,d => weekday(d) && d !== holiday));
});

test('排行支持收益、回撤、波动和成交次数，并列不挤掉标的', () => {
  const rows = fixture(21);
  rows[0].equity.recovery = 8000;
  rows[20].equity.recovery = 12000;
  const stats = mapKeys({ trades: 4 });
  stats.dip = { trades: 0 };
  const { whole } = review(rows);
  const rank = sort => historyRanks(keys, whole, stats, sort);
  assert.equal(rank('gain')[0].key, 'recovery');
  assert.equal(rank('trades')[0].key, 'dip');
  assert.equal(rank('volatility').at(-1).key, 'recovery');
  assert.equal(rank('drawdown').at(-1).key, 'recovery');
  assert.deepEqual(rank('drawdown').map(row => row.rank), [1,1,1,1,1,6]);
  assert.deepEqual(rank('gain').map(row => row.rank), [1,2,2,2,2,2]);
});
