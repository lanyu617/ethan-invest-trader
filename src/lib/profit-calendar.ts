import { periodKey } from '../portfolio';

export type CalendarPeriod = 'day' | 'week' | 'month' | 'year';
export interface CalendarSlot { key: string; label: string; start: string; end: string }
const iso = (date: Date) => date.toISOString().slice(0, 10);
export function calendarSlots(period: CalendarPeriod, month: string, today: string, firstYear = 2026): CalendarSlot[] {
  const year = Number(month.slice(0, 4)), m = Number(month.slice(5, 7)) - 1;
  const start = new Date(Date.UTC(year, m, 1)), end = new Date(Date.UTC(year, m + 1, 0));
  if (period === 'year') return Array.from({ length: Math.max(0, Number(today.slice(0, 4)) - firstYear + 1) }, (_, i) => {
    const y = String(firstYear + i); return { key: y, label: `${y}年`, start: `${y}-01-01`, end: `${y}-12-31` };
  });
  if (period === 'month') return Array.from({ length: 12 }, (_, i) => {
    const key = `${year}-${String(i + 1).padStart(2, '0')}`;
    return { key, label: `${i + 1}月`, start: `${key}-01`, end: iso(new Date(Date.UTC(year, i + 1, 0))) };
  });
  if (period === 'day') return Array.from({ length: end.getUTCDate() }, (_, i) => {
    const day = iso(new Date(Date.UTC(year, m, i + 1)));
    return { key: day, label: String(i + 1), start: day, end: day };
  });
  start.setUTCDate(start.getUTCDate() - (start.getUTCDay() + 6) % 7);
  const slots: CalendarSlot[] = [];
  while (start <= end) {
    const first = iso(start), last = iso(new Date(start.getTime() + 6 * 86400000));
    slots.push({ key: periodKey(first, 'week'), label: `${first.slice(5).replace('-', '.')}–${last.slice(5).replace('-', '.')}`, start: first, end: last });
    start.setUTCDate(start.getUTCDate() + 7);
  }
  return slots;
}
