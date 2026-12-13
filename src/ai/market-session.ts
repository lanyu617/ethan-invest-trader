import { earlyClose, marketTime, newYorkDay } from './market-clock.mjs';

const date = (t: number) => new Date(t).toISOString().slice(0, 10);
export const nextDay = (day: string, step = 1) => date(Date.parse(day) + step * 86400000);
export const validDay = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d)) && date(Date.parse(d)) === d;

// Regular US equities calendar. New Year's Day on Saturday has no Friday
// observance. The DTC settlement calendar also has bank-only closures.
// https://www.nyse.com/trade/hours-calendars
// https://files.dtcc.com/download/assets/23036-25/9fd437c6cea411f0b57c0aec4933d5f6
const calendars = new Map<number, Set<string>>();
function holidays(y: number) {
  const existing = calendars.get(y);
  if (existing) return existing;
  const days = new Set<string>();
  function fixed(month: number, day: number) {
    const t = Date.UTC(y, month - 1, day), w = new Date(t).getUTCDay();
    if (w === 6 && month === 1) return;
    days.add(date(t + (w === 0 ? 1 : w === 6 ? -1 : 0) * 86400000));
  }
  function weekday(month: number, start: number, dow = 1) {
    const t = Date.UTC(y, month - 1, start);
    days.add(date(t + ((dow - new Date(t).getUTCDay() + 7) % 7) * 86400000));
  }
  fixed(1, 1); fixed(7, 4); fixed(12, 25);
  if (y >= 2022) fixed(6, 19);
  weekday(1, 15); weekday(2, 15); weekday(5, 25); weekday(9, 1); weekday(11, 22, 4);
  // Gregorian Easter (Meeus/Jones/Butcher), less two days for Good Friday.
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, f = Math.floor((b + 8) / 25);
  const h = (19*a + b - Math.floor(b/4) - Math.floor((b-f+1)/3) + 15) % 30;
  const l = (32 + 2*(b%4) + 2*Math.floor(c/4) - h - c%4) % 7;
  const v = h + l - 7*Math.floor((a+11*h+22*l)/451) + 114;
  days.add(date(Date.UTC(y, Math.floor(v/31)-1, v%31-1)));
  calendars.set(y, days);
  return days;
}

const exceptional = new Set(['2012-10-29','2012-10-30','2018-12-05','2025-01-09']);
export function isTradingDay(day: string) {
  if (!validDay(day)) return false;
  const d = new Date(day), dow = d.getUTCDay();
  return dow !== 0 && dow !== 6 && !holidays(d.getUTCFullYear()).has(day) && !exceptional.has(day);
}

// T+1 for ordinary shares and ETFs. The 2025 national day of mourning was
// an exchange closure with clearance and settlement still operating.
export function settlementDay(day: string) {
  if (!validDay(day)) throw new RangeError('无效交易日期');
  for (let s = nextDay(day); ; s = nextDay(s)) {
    if (!isTradingDay(s) && !exceptional.has(s)) continue;
    const d = new Date(s), month = d.getUTCMonth()+1, n = d.getUTCDate(), dow = d.getUTCDay();
    if (month === 10 && dow === 1 && n >= 8 && n <= 14) continue;
    // Fed banks open Friday if Veterans Day falls on Saturday (e.g. 2028).
    // https://www.federalreserve.gov/aboutthefed/k8.htm
    if (month === 11 && (n === 11 || (n === 12 && dow === 1))) continue;
    return s;
  }
}

export interface TradingSession {
  day: string;
  start: string;
  end: string;
  early: boolean;
}

// The active or next regular equity session. A Day order expires at the
// closing auction, even when that happens before the usual 16:00 ET.
export function tradingSession(now: number): TradingSession {
  for (let day = newYorkDay(now); ; day = nextDay(day)) {
    if (!isTradingDay(day)) continue;
    const early = earlyClose(day);
    const end = marketTime(day, early ? 13 : 16);
    if (now < Date.parse(end)) return { day, start: marketTime(day, 9, 30), end, early };
  }
}

export function confirmedSession(session: {start: string; end: string} | undefined, now: number): boolean {
  if (!session || !Number.isFinite(now)) return false;
  const start = Date.parse(session.start), end = Date.parse(session.end);
  if (!(start <= now && now < end)) return false;
  const expected = tradingSession(now);
  return start === Date.parse(expected.start) && end === Date.parse(expected.end);
}
