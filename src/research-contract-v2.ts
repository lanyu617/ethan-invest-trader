// Single source for Lab and Trader. This file alone is the portable reader.
// No clock, storage, market data, strategy engine or Node imports.
export const V2_MAX_BYTES = 256 * 1024;
export const V2_SYMBOLS = Object.freeze([
  'QQQ', 'TQQQ', 'QLD', 'SPXL', 'SSO', 'SPYU', 'MSFT', 'META', 'NVDA', 'GOOGL', 'TSLA',
  'AMZN', 'KO', 'AVGO', 'BRK/B', 'LLY', 'WMT', 'JPM', 'V', 'JNJ', 'MA', 'AMD', 'ORCL',
] as const);
export const V2_WINDOWS = Object.freeze([21, 63, 126, 252] as const);
export const V2_AMOUNTS = Object.freeze([500, 2000, 10000] as const);
export const V2_STRATEGIES = Object.freeze([
  'passive', 'trend', 'breakout', 'dip', 'volatility', 'recovery', 'momentum', 'meanReversion',
] as const);
export const V2_POLICY = Object.freeze({
  schemaVersion: 2, kind: 'historical', strategySet: 'study-daily', modelVersion: '1.0.0',
  origin: 'cash', currency: 'USD', basis: 'split-adjusted', dividends: 'cash-excluded',
  calendarVersion: 'nyse-v1', frequency: 'daily', feeBps: 10, slippageBps: 0, riskFreePct: 0,
  warmup: 50,
} as const);

const groups = ['急跌反弹', '上涨', '下跌', '震荡'] as const;
type Balance = [string, number];
type Period = {
  name: typeof groups[number]; n: number; base: number | null; strategy: number | null; wins: number;
};
export type ResearchSeriesV2 = {
  id: typeof V2_STRATEGIES[number]; version: typeof V2_POLICY.modelVersion;
  equity: number; returnPct: number; drawdownPct: number; maxDrawdownDays: number;
  volatilityPct: number; sharpe: number | null; stabilityPct: number;
  trades: number; costs: number; exposurePct: number; periods: Period[]; values: Balance[];
};
export type ResearchSnapshotV2 = typeof V2_POLICY & {
  symbol: typeof V2_SYMBOLS[number]; initialCash: typeof V2_AMOUNTS[number];
  window: typeof V2_WINDOWS[number]; asOfTradingDay: string; startDay: string;
  computedAtUtc: string; revision: number; inputHash: string; series: ResearchSeriesV2[];
};

function check(ok: unknown): asserts ok {
  if (!ok) throw new RangeError('无效的研究快照');
}
function dataKey(obj: object, key: string | number) {
  const desc = Object.getOwnPropertyDescriptor(obj, key);
  return desc?.enumerable && Object.hasOwn(desc, 'value');
}
// Also used on the producer's input. An object obtained from a cache may not
// be a JSON value: reject inherited data, accessors and hidden extra fields.
export function assertFields(value: unknown, fields: string) {
  const keys = fields.split(' ');
  check(value && typeof value === 'object' && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value)) &&
    Reflect.ownKeys(value).length === keys.length && keys.every(k => dataKey(value, k)));
}
export function assertList(value: unknown, min: number, max: number = min) {
  check(Array.isArray(value) && Object.getPrototypeOf(value) === Array.prototype &&
    value.length >= min && value.length <= max && Reflect.ownKeys(value).length === value.length + 1);
  for (let i = 0; i < value.length; i++) check(dataKey(value, i));
}

// nyse-v1 is finite. In particular, July 2 2026 is a regular session.
const holidays = new Set([
  '2025-01-01', '2025-01-09', '2025-01-20', '2025-02-17', '2025-04-18', '2025-05-26',
  '2025-06-19', '2025-07-04', '2025-09-01', '2025-11-27', '2025-12-25',
  '2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25',
  '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25',
  '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31',
  '2027-06-18', '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24',
]);
const early = new Set([
  '2025-07-03', '2025-11-28', '2025-12-24', '2026-11-27', '2026-12-24', '2027-11-26',
]);
const days: string[] = [];
const cutoffs: number[] = [];
const nyHour = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' });
for (let t = Date.UTC(2025, 0, 1, 12); t < Date.UTC(2028, 0, 1); t += 86400000) {
  const date = new Date(t);
  const day = date.toISOString().slice(0, 10);
  if ([0, 6].includes(date.getUTCDay()) || holidays.has(day)) continue;
  // New York offset at UTC noon and at the close is the same on a trading day.
  days.push(day);
  cutoffs.push(t + ((early.has(day) ? 13 : 16) - Number(nyHour.format(t))) * 3600000 + 1200000);
}
function currentAt(index: number, ms: number) {
  return index >= 0 && Number.isFinite(ms) && ms >= cutoffs[index] &&
    ms < (cutoffs[index + 1] ?? Date.UTC(2028, 0, 1, 5));
}
export function researchFreshV2(s: ResearchSnapshotV2, nowMs: number): boolean {
  return currentAt(days.indexOf(s.asOfTradingDay), nowMs) && Date.parse(s.computedAtUtc) <= nowMs + 180000;
}

const equal = (a: number, b: number) => Number.isFinite(a) && Math.abs(a - b) < 1e-8;
const money = (n: number) => Number.isFinite(n) && n >= 0 && n <= 1e12 && Math.round(n * 100) / 100 === n;

// A single definition for constructing and independently checking the transmitted
// 21-session aggregates. The benchmark is the same-size whole-share passive run.
export function studyPeriodsV2(values: Balance[], benchmark: Balance[], cash: number): Period[] {
  check(values.length === benchmark.length && values.length > 0 && values.length <= 252 && values.length % 21 === 0);
  const bins = groups.map(name => ({ name, n: 0, base: 0, strategy: 0, wins: 0 }));
  for (let end = values.length; end > 0; end -= 21) {
    const start = benchmark[end - 22]?.[1] ?? cash;
    const finish = benchmark[end - 1][1];
    const low = Math.min(...benchmark.slice(end - 21, end).map(p => p[1]));
    const base = 100 * (finish / start - 1);
    const strategy = 100 * (values[end - 1][1] / (values[end - 22]?.[1] ?? cash) - 1);
    const bin = bins[low <= start * 0.9 && finish >= low * 1.1 ? 0 : base >= 5 ? 1 : base <= -5 ? 2 : 3];
    bin.n++;
    bin.base += base;
    bin.strategy += strategy;
    if (strategy > base) bin.wins++;
  }
  return bins.map(p => ({ ...p, base: p.n ? p.base / p.n : null, strategy: p.n ? p.strategy / p.n : null }));
}

function validateSeries(line: ResearchSeriesV2, i: number, s: ResearchSnapshotV2, start: number) {
  assertFields(line, 'id version equity returnPct drawdownPct maxDrawdownDays volatilityPct sharpe stabilityPct trades costs exposurePct periods values');
  check(line.id === V2_STRATEGIES[i] && line.version === V2_POLICY.modelVersion &&
    Number.isSafeInteger(line.trades) && line.trades >= 0 && line.trades <= (i === 0 ? 1 : s.window) &&
    money(line.costs) && Number.isFinite(line.exposurePct) && line.exposurePct >= 0 && line.exposurePct <= 100.01);
  assertList(line.values, s.window);
  const returns: number[] = [];
  let previous: number = s.initialCash, peak = previous, dd = 0, below = 0, longest = 0, positive = 0;
  for (const [j, p] of line.values.entries()) {
    assertList(p, 2);
    const equity = p[1];
    check(p[0] === days[start + j] && money(equity) && equity > 0);
    returns.push(equity / previous - 1);
    previous = equity;
    peak = Math.max(peak, equity);
    dd = Math.min(dd, 100 * (equity / peak - 1));
    below = equity < peak ? below + 1 : 0;
    longest = Math.max(longest, below);
    if ((j + 1) % 21 === 0 && equity > (line.values[j - 21]?.[1] ?? s.initialCash)) positive++;
  }
  const avg = returns.reduce((a, b) => a + b, 0) / s.window;
  const sd = Math.sqrt(returns.reduce((sum, r) => sum + (r - avg) ** 2, 0) / (s.window - 1));
  check(line.equity === previous && equal(line.returnPct, 100 * (previous / s.initialCash - 1)) &&
    equal(line.drawdownPct, dd) && line.maxDrawdownDays === longest &&
    equal(line.volatilityPct, sd * Math.sqrt(252) * 100) && equal(line.stabilityPct, positive / (s.window / 21) * 100) &&
    (sd > 1e-14 ? line.sharpe !== null && equal(line.sharpe, avg / sd * Math.sqrt(252)) : line.sharpe === null));
  if (!line.trades) check(line.costs === 0 && line.exposurePct === 0 && peak === s.initialCash && dd === 0);
  assertList(line.periods, groups.length);
  const expected = studyPeriodsV2(line.values, s.series[0].values, s.initialCash);
  for (const [j, p] of line.periods.entries()) {
    assertFields(p, 'name n base strategy wins');
    const e = expected[j];
    check(p.name === e.name && p.n === e.n && p.wins === e.wins &&
      (e.base === null ? p.base === null : p.base !== null && equal(p.base, e.base)) &&
      (e.strategy === null ? p.strategy === null : p.strategy !== null && equal(p.strategy, e.strategy)));
  }
}

const fields = Object.keys(V2_POLICY).join(' ') +
  ' symbol initialCash window asOfTradingDay startDay computedAtUtc revision inputHash series';
export function parseResearchSnapshotV2(value: unknown): ResearchSnapshotV2 {
  assertFields(value, fields);
  const s = value as ResearchSnapshotV2;
  check(Object.entries(V2_POLICY).every(([key, expected]) => s[key as keyof typeof V2_POLICY] === expected) &&
    V2_SYMBOLS.includes(s.symbol) && V2_AMOUNTS.includes(s.initialCash) && V2_WINDOWS.includes(s.window) &&
    typeof s.inputHash === 'string' && /^[0-9a-f]{64}$/.test(s.inputHash) &&
    Number.isSafeInteger(s.revision) && s.revision > 0 && s.revision <= 2147483647);
  const end = days.indexOf(s.asOfTradingDay);
  const start = end - s.window + 1;
  check(start >= s.warmup && s.startDay === days[start] && typeof s.computedAtUtc === 'string' &&
    s.computedAtUtc.length === 24 && currentAt(end, Date.parse(s.computedAtUtc)) &&
    new Date(s.computedAtUtc).toISOString() === s.computedAtUtc);
  assertList(s.series, V2_STRATEGIES.length);
  for (const [i, line] of s.series.entries()) validateSeries(line, i, s, start);
  return s;
}

// Use for signed compact JSON only. Reject duplicate keys, invalid UTF-8 and
// non-canonical numbers before handing the parsed snapshot to storage.
export function decodeResearchSnapshotV2(bytes: Uint8Array): ResearchSnapshotV2 {
  try {
    check(bytes instanceof Uint8Array && bytes.byteLength > 0 && bytes.byteLength <= V2_MAX_BYTES);
    const body = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    const snapshot = parseResearchSnapshotV2(JSON.parse(body));
    check(JSON.stringify(snapshot) === body);
    return snapshot;
  } catch {
    throw new RangeError('无效的研究快照');
  }
}

// v1 is owned by Trader. Never retry a failed v2 or unknown version as v1.
export function parseVersionedSnapshot<T>(value: unknown, parseV1: (v: unknown) => T): T | ResearchSnapshotV2 {
  check(value && typeof value === 'object' && dataKey(value, 'schemaVersion'));
  const version = (value as { schemaVersion: unknown }).schemaVersion;
  if (version === 1) return parseV1(value);
  check(version === 2);
  return parseResearchSnapshotV2(value);
}

// Storage slot, not an URL. BRK/B is intentionally kept as a single JSON string.
export function snapshotSlotV2(s: ResearchSnapshotV2): string {
  return JSON.stringify([s.schemaVersion, s.strategySet, s.modelVersion, s.calendarVersion,
    s.symbol, s.currency, s.initialCash, s.window]);
}
