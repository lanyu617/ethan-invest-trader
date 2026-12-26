import type { DayPlan } from './day-plan';
import { marketTime } from './market-clock.mjs';
import { tradingSession } from './market-session';

interface AlertSlot { day: string; key: string; close: boolean; at: string; end: string }
interface AlertData {
  price: number; quoteAt: string; prior: number | null; previous: number | null;
  plan?: DayPlan; handledIds: string[]; masked: boolean; holdBuys: boolean;
}

const minute = 60000;
const retries = 5 * minute;
export const ALERT_MINUTES = [2,30,60,90,120,150,180] as const;
export const AI_REVIEW_MINUTES = 60;
export const isReviewSlot = (slot:AlertSlot) => !slot.close &&
  slot.at === marketTime(slot.day,9,30 + AI_REVIEW_MINUTES);
const clock = (timeZone: string) => new Intl.DateTimeFormat('zh-CN', {
  timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const ny = clock('America/New_York'), beijing = clock('Asia/Shanghai');

export function alertSlot(now: number): AlertSlot | null {
  if (!Number.isFinite(now)) return null;
  // At the closing bell tradingSession(now) already points to the next session.
  const { day, start, end } = tradingSession(now - retries);
  const opening = Date.parse(start);
  const times = ALERT_MINUTES.map(offset => opening + offset * minute);
  const closing = Date.parse(end);
  const at = [...times, closing].find(t => now >= t && now < t + retries);
  if (at === undefined) return null;
  return { day, key: ny.format(at), close: at === closing, at: new Date(at).toISOString(), end };
}

const usd = (price: number) => '$' + price.toFixed(2);
function change(price: number, base: number | null, label: string) {
  if (base === null || !Number.isFinite(base) || base <= 0) return '';
  const pct = Number(((price / base - 1) * 100).toFixed(2));
  return label + ' ' + (pct > 0 ? '+' : '') + pct.toFixed(2) + '%';
}

function orderSummary(slot: AlertSlot, data: AlertData, quoteAt: number) {
  if (data.masked) return '';
  if (slot.close) return '请核对 Schwab 当日成交。';
  const plan = data.plan;
  if (!plan || plan.blocked || plan.day !== slot.day ||
      !(Date.parse(plan.expiresAt) > Math.max(Date.parse(slot.at), quoteAt))) return '请更新今日交易计划。';

  const hold = data.holdBuys || plan.verdict === 'avoid' || plan.verdict === 'observe';
  const handled = new Set(data.handledIds);
  const pending = { buy: [] as number[], sell: [] as number[] };
  let reached = 0;
  for (const order of plan.orders) {
    if (handled.has(order.id) || (hold && order.side === 'buy')) continue;
    // Both Buy Limit and Sell Stop have a downward trigger. Neither implies a fill.
    if (order.review || data.price <= order.price) reached++;
    else pending[order.side].push(order.price);
  }
  const notes = [];
  if (reached) notes.push('已触价 ' + reached + ' 笔，请核对成交。');
  const next = [];
  if (pending.buy.length) next.push('限价买 ' + pending.buy.length + ' 笔，最近 ' + usd(Math.max(...pending.buy)));
  if (pending.sell.length) next.push('止盈卖 ' + pending.sell.length + ' 笔，最近 ' + usd(Math.max(...pending.sell)));
  if (next.length) notes.push('待挂 ' + next.join(' · '));
  if (hold) notes.push('暂缓新增');
  return notes.join(' ') || '暂无待挂委托。';
}

export function alertMessage(slot: AlertSlot, data: AlertData): { title: string; body: string; tag: string } {
  const tag = 'tqqq-' + slot.day + '-' + slot.key.replace(':', '');
  const quoteAt = Date.parse(data.quoteAt), at = Date.parse(slot.at);
  const label = slot.close ? (quoteAt === at ? 'TQQQ 收盘' : 'TQQQ 最新报价') : 'TQQQ';
  if (!Number.isFinite(data.price) || data.price <= 0 || !Number.isFinite(quoteAt) ||
      quoteAt < Date.parse(marketTime(slot.day, 9, 30)) || quoteAt <= at - 20 * minute || quoteAt >= at + retries) {
    return { tag, title: 'TQQQ', body: slot.close ? '收盘价待更新。' : '报价待更新。' };
  }
  const title = [label + ' ' + usd(data.price), change(data.price, data.prior, '较昨收')].filter(Boolean).join(' · ');
  const stamp = '北京 ' + beijing.format(quoteAt) + ' 报价';
  const movement = [stamp, change(data.price, data.previous, '较上次')].filter(Boolean).join(' · ');
  const delayed = slot.close && quoteAt !== at ? '收盘价待更新。' : '';
  return { title, body: [movement, delayed + orderSummary(slot, data, quoteAt)].filter(Boolean).join('\n'), tag };
}
