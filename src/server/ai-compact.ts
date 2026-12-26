type Fields = Record<string, unknown>;
const record = (v: unknown): v is Fields => !!v && typeof v === 'object' && !Array.isArray(v);

// A table is safe only when every row has exactly the same fields. Missing
// fields must never become zeroes or nulls as a side effect of encoding.
function table(rows: unknown) {
  if (!Array.isArray(rows) || rows.length < 2 || !record(rows[0])) return rows;
  const columns = Object.keys(rows[0]);
  if (!rows.every(row => record(row) && columns.length === Object.keys(row).length &&
    columns.every(k => Object.hasOwn(row, k) && row[k] !== undefined))) return rows;
  return { columns, rows: rows.map(row => columns.map(k => row[k])) };
}

function series(rows: unknown, keys: string[]): rows is Fields[] {
  return Array.isArray(rows) && rows.length > 0 && rows.every(r => record(r) &&
    Object.keys(r).length === keys.length + 1 && typeof r.at === 'string' && keys.every(k => Number.isFinite(r[k])));
}

function marketData(metrics: unknown) {
  if (!record(metrics)) return { metrics };
  const calendars: Fields = {};
  const lookup = new Map<string, string>();
  function calendar(rows: Fields[]) {
    const times = rows.map(r => String(r.at));
    const key = JSON.stringify(times);
    const found = lookup.get(key);
    if (found) return found;
    const id = 'D' + (lookup.size + 1);
    lookup.set(key, id);
    // Keep the original timezone, milliseconds and non-standard close times.
    // Only dates sharing the very same suffix can use this short form.
    const suffix = times[0].slice(10);
    calendars[id] = times.length > 1 && times.every(t => /^\d{4}-\d{2}-\d{2}T/.test(t) && t.slice(10) === suffix)
      ? { dates: times.map(t => t.slice(0, 10)), suffix } : times;
    return id;
  }
  const values = Object.values(metrics), first = values[0];
  const basis = record(first) && typeof first.basis === 'string' &&
    values.every(m => record(m) && m.basis === first.basis) ? first.basis : undefined;
  const keys = ['open', 'high', 'low', 'close', 'volume'];
  const result = Object.entries(metrics).map(([symbol, m]) => {
    if (!record(m)) return [symbol, m];
    const copy = { ...m };
    if (basis !== undefined) delete copy.basis;
    const bars = m.recentBars, closes = m.recentCloses;
    const hasBars = series(bars, keys);
    if (hasBars) copy.recentBars = { calendar: calendar(bars), OHLCV: bars.map(b => keys.map(k => b[k])) };
    if (series(closes, ['price'])) {
      // Only remove an identical suffix. Mismatched marks and incomplete
      // daily bars are independent evidence and must both remain visible.
      const overlaps = hasBars && closes.length >= bars.length && bars.every((b, i) => {
        const c = closes[closes.length - bars.length + i];
        return c.at === b.at && c.price === b.close;
      });
      const keep = overlaps ? closes.slice(0, -bars.length) : closes;
      delete copy.recentCloses;
      if (keep.length) copy[overlaps ? 'earlierCloses' : 'recentCloses'] = {
        calendar: calendar(keep), prices: keep.map(c => c.price),
      };
    }
    return [symbol, copy];
  });
  return { marketBasis: basis, calendars: lookup.size ? calendars : undefined, metrics: Object.fromEntries(result) };
}

function events(news: unknown, sources: unknown) {
  let data = news;
  if (typeof data === 'string' && data.trimStart().startsWith('[')) {
    try { data = JSON.parse(data); } catch { return news; }
  }
  if (!Array.isArray(data) || !Array.isArray(sources)) return news;
  return data.map(event => {
    if (!record(event) || typeof event.url !== 'string' || Object.hasOwn(event, 'sourceId')) return event;
    const source = sources.find(s => record(s) && s.url === event.url && typeof s.id === 'string' && /^NEWS_\d+$/.test(s.id));
    if (!source) return event;
    const { url, ...fields } = event;
    return { ...fields, sourceId: source.id };
  });
}

// Compact only the outbound, already-sanitised analysis input. The persisted
// report, evidence links and server-side checks operate on the originals.
export function compactInput(raw: Fields): string {
  const { asOf, focus, risk, snapshot, plan, metrics, news, evidenceSources, limitations, research } = raw;
  let trading = raw.trading;
  if (record(trading)) {
    const data = { ...trading };
    if (JSON.stringify(data.riskSettings) === JSON.stringify(risk)) delete data.riskSettings;
    for (const key of ['lots', 'scenarios']) if (Array.isArray(data[key])) data[key] = table(data[key]);
    trading = data;
  }
  return JSON.stringify({ asOf, focus, risk, snapshot, plan, trading, ...marketData(metrics),
    news: events(news, evidenceSources), evidenceSources, limitations, research, decisionHistory:raw.decisionHistory });
}
