import { isCash, symbolOf, type Entry, type Market } from '../portfolio';
import { lotTarget } from './snowball';

const ny = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/New_York' });
const eps = 1e-7;
const five = () => [0, 0, 0, 0, 0];
const sum = (a: number[]) => a.reduce((s, x) => s + x, 0);
const date = (t: number) => new Date(t).toISOString().slice(0, 10);
const next = (day: string, step = 1) => date(Date.parse(day) + step * 86400000);
const validDay = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d)) && date(Date.parse(d)) === d;

// Regular US equities calendar. New Year's Day on Saturday has no Friday
// observance. The DTC settlement calendar also has bank-only closures.
// https://www.nyse.com/trade/hours-calendars
// https://www.dtcc.com/-/media/Files/pdf/2026/3/6/a9732.pdf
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
  for (let s = next(day); ; s = next(s)) {
    if (!isTradingDay(s) && !exceptional.has(s)) continue;
    const d = new Date(s), month = d.getUTCMonth()+1, n = d.getUTCDate(), dow = d.getUTCDay();
    if (month === 10 && dow === 1 && n >= 8 && n <= 14) continue;
    if (month === 11 && (n === 11 || (n === 12 && dow === 1) || (n === 10 && dow === 5))) continue;
    return s;
  }
}

// A negative sleeve is an unassigned legacy purchase. Sleeve zero is the
// protected position. Aggregate same-day fills at their actual cost.
interface Batch { day: string; sleeve: number; shares: number; price: number; cost: number; factor: number }
function merge(batches: Batch[], lot: Batch) {
  if (lot.shares <= eps) return;
  const existing = batches.find(x => x.sleeve === lot.sleeve && x.day === lot.day);
  if (!existing) { batches.push(lot); return; }
  const qty = existing.shares + lot.shares;
  existing.price = (existing.price*existing.shares + lot.price*lot.shares)/qty;
  existing.cost = (existing.cost*existing.shares + lot.cost*lot.shares)/qty;
  existing.shares = qty;
}
const units = (a: Batch[]) => a.reduce((n, x) => n + x.shares, 0);

function tag(note: string) {
  const normalized = note.normalize('NFKC').replaceAll('【','[').replaceAll('】',']');
  const tags = [...normalized.matchAll(/\[([^\[\]]+)\]/g)]
    .map(m => m[1].replace(/\s/g, '')).filter(t => /底仓|档/.test(t));
  if (!tags.length) return -1;
  if (tags.length !== 1 || !/^(底仓|[1-5]档)$/.test(tags[0])) return null;
  return tags[0] === '底仓' ? 0 : Number(tags[0][0]);
}

// Reserve the oldest unassigned shares before matching unlabelled exits.
// Explicit buys and sales of the passive sleeve always take precedence.
function protectedLots(batches: Batch[], total: number) {
  const core = units(batches.filter(l => l.sleeve === 0));
  const protectedQty = new Map<Batch, number>();
  let need = Math.min(total, Math.max(1, Math.round(total*.1))) - core;
  for (const lot of batches) {
    if (need <= eps) break;
    if (lot.sleeve !== -1) continue;
    const q = Math.min(need, lot.shares);
    protectedQty.set(lot, q);
    need -= q;
  }
  return protectedQty;
}

function assignLegacy(batches: Batch[]) {
  const reserve = protectedLots(batches, units(batches));
  const entries = batches.filter(l => l.sleeve === -1);
  let offset = 0;
  for (const lot of entries) {
    const saved = reserve.get(lot) ?? 0;
    merge(batches, {...lot, sleeve:0, shares:saved});
    const qty = lot.shares - saved, equal = Math.floor(qty/5);
    let remainder = qty - 5*equal;
    for (let j=0; j<5; j++) {
      const extra = Math.min(1, remainder);
      merge(batches, {...lot, sleeve:1+(offset+j)%5, shares:equal+extra});
      remainder -= extra;
    }
    offset = (offset + Math.ceil(qty - 5*equal)) % 5;
  }
  return batches.filter(l => l.sleeve !== -1);
}

// Reconstruct one cash balance per sleeve by assuming equal initial funding.
// For legacy books, only remaining cost is assigned, with historical gains
// pooled. Shrink positive balances together if inferred funding is negative.
function balances(cash: number | null, flows: number[]) {
  if (cash === null || cash <= 0) return five();
  const seed = (cash - sum(flows))/5;
  const weights = flows.map(f => Math.max(0, seed + f));
  const total = sum(weights);
  return weights.map(w => total > 0 ? cash*(w/total) : cash/5);
}

// Validate the complete post-entry bar sequence. Walk backward once, using
// each split on highs strictly before the split date. Neither the purchase
// day nor today's trading contributes to a standing stop.
function highWater(quote: Market, splits: Map<string, number>, oldest: string, today: string,
                   now: number, issues: Set<string>) {
  const highs = new Map<string, number>(), peak = new Map<string, number | null>();
  for (const b of quote.bars ?? []) {
    const at = Date.parse(b.at);
    if (!Number.isFinite(at) || at > now) continue;
    const d = ny.format(at);
    if (d >= today || d <= oldest) continue;
    if (![b.open,b.high,b.low,b.close].every(Number.isFinite) || b.low <= 0 ||
        b.low > Math.min(b.open,b.close) || b.high < Math.max(b.open,b.close) || highs.has(d)) {
      issues.add('TQQQ 日线异常或重复，无法核对止盈峰值');
      continue;
    }
    highs.set(d,b.high);
  }
  let factor = splits.get(today) ?? 1, best: number | null = null, complete = true;
  for (let d = next(today,-1); d >= oldest; d = next(d,-1)) {
    peak.set(d, complete ? best : null);
    if (d === oldest) break;
    if (isTradingDay(d)) {
      const high = highs.get(d);
      if (!high) {
        complete = false;
        issues.add('TQQQ 持仓期间日线缺失，无法核对止盈峰值');
      } else best = Math.max(best ?? 0, high/factor);
    }
    factor *= splits.get(d) ?? 1;
  }
  return peak;
}

export function researchBook(entries: Entry[], quote: Market, now: number) {
  const today = ny.format(now), issues = new Set<string>(), notes = new Set<string>();
  const flows = five(), trades: Entry[] = [], splits = new Map<string, number>();
  let lots: Batch[] = [], cashFlow = 0, funded = false, pending = 0, estimated = false, boughtToday = false;
  if (!quote.bars?.length || !Number.isFinite(quote.price) || quote.price <= 0) issues.add('TQQQ 行情或日线缺失');
  const day = (e: Entry) => e.tradeDate ?? ny.format(Date.parse(e.at));
  for (const e of entries) {
    const time = Date.parse(e.at);
    if (!Number.isFinite(time) || !validDay(day(e))) { issues.add('交易时间无效'); continue; }
    const d = day(e);
    if (time > now || d > today) { issues.add('账户有尚未生效的记录，等待记账后再评估'); continue; }
    if (isCash(e.kind)) {
      funded = true;
      cashFlow += e.kind === 'cash' ? e.price : -e.price;
    } else if (e.kind === 'dividend') cashFlow += e.price-e.fee;
    else if (e.kind === 'buy') cashFlow -= e.amount ?? e.price*e.shares+e.fee;
    else if (e.kind === 'sell') {
      const net = e.amount ?? e.price*e.shares-e.fee;
      cashFlow += net;
      if (today < settlementDay(d)) pending += Math.max(0, net);
    }
    if (symbolOf(e) !== 'TQQQ' || !['buy','sell','split'].includes(e.kind)) continue;
    if (e.kind === 'split') {
      if (splits.has(d)) issues.add('同日重复拆股，请核对记录');
      splits.set(d, e.price/e.shares);
    }
    trades.push(e);
  }
  const marketSplits = new Set<string>();
  for (const s of quote.splits ?? []) {
    if (s.symbol && s.symbol !== 'TQQQ') continue;
    const t = Date.parse(s.at);
    if (!Number.isFinite(t) || !(s.ratio > 0 && Number.isFinite(s.ratio))) { issues.add('TQQQ 拆股数据异常'); continue; }
    if (t > now) continue;
    const d = ny.format(t), known = splits.get(d);
    if (marketSplits.has(d)) issues.add('行情含重复的 TQQQ 拆股记录');
    marketSplits.add(d);
    if (known !== undefined) {
      if (Math.abs(known-s.ratio)>eps) issues.add('TQQQ 拆股比例与交易记录冲突');
      continue;
    }
    splits.set(d,s.ratio);
    trades.push({kind:'split',at:s.at,id:'split-'+d,price:s.ratio,shares:1,fee:0,note:''});
  }
  trades.sort((a,b)=>Date.parse(a.at)-Date.parse(b.at)||a.id.localeCompare(b.id));
  for (const e of trades) {
    if (e.kind === 'split') {
      const ratio = e.price/e.shares;
      for (const l of lots) { l.price/=ratio; l.cost/=ratio; l.shares*=ratio; l.factor*=ratio; }
      continue;
    }
    const d = day(e), label = tag(e.note ?? '');
    if (label === null) issues.add('档位标记冲突或越界，请仅标记 [底仓] 或 [1档] 至 [5档]');
    const sleeve = label ?? -1;
    if (sleeve < 0) estimated = true;
    if (e.kind === 'buy') {
      const debit = e.amount ?? e.price*e.shares+e.fee;
      if (sleeve > 0) flows[sleeve-1] -= debit;
      merge(lots, {day:d,sleeve,shares:e.shares,price:e.price,cost:debit/e.shares,factor:1});
      if (d === today) boughtToday = true;
      continue;
    }
    if (sleeve >= 0 && lots.some(l=>l.sleeve<0)) lots = assignLegacy(lots);
    if (sleeve > 0) flows[sleeve-1] += e.amount ?? e.price*e.shares-e.fee;
    const reserve = protectedLots(lots, units(lots)-e.shares);
    const candidates = lots.filter(l=>sleeve<0||l.sleeve===sleeve)
      .sort((a,b)=>Number(a.sleeve===0)-Number(b.sleeve===0) ||
        Number(a.day===d)-Number(b.day===d) || a.cost-b.cost || a.day.localeCompare(b.day));
    let remaining = e.shares;
    for (const l of candidates) {
      if (remaining<=eps) break;
      const removed = Math.min(remaining,l.shares-(reserve.get(l)??0));
      if (removed<=eps) continue;
      if (sleeve<0 && l.sleeve===0) notes.add('未标注卖出超过滚动持仓，余量已从底仓扣除，请核对');
      l.shares -= removed;
      remaining -= removed;
    }
    if (remaining>eps) issues.add('卖出股数超过对应档位或底仓，请核对批次与拆股');
    lots = lots.filter(l=>l.shares>eps);
  }
  lots = assignLegacy(lots);
  const core = units(lots.filter(l=>l.sleeve===0)), held = units(lots);
  const rolling = lots.filter(l=>l.sleeve>0).sort((a,b)=>a.day.localeCompare(b.day)||a.sleeve-b.sleeve);
  const highs = highWater(quote,splits,rolling[0]?.day??today,today,now,issues);
  const cash = funded ? cashFlow : null;
  if (estimated) {
    notes.add('未标注旧仓按最早持股优先预留约一成底仓，余股估分五档，请核对归属');
    flows.fill(0);
    for (const lot of rolling) flows[lot.sleeve-1] -= lot.cost*lot.shares;
  }
  if (trades.some(t=>t.kind==='sell')) notes.add('卖出按备注匹配，未标档先扣滚动仓，档内优先旧批次中成本较低者，请核对券商记录');
  notes.add(estimated?'各档余额按剩余持仓成本估算，历史盈亏共同分摊':'各档余额按等额起始资金和各档净收支估算');
  return {core,held,pending,boughtToday,cash,estimated,sleeveCash:balances(cash,flows),
    issues:[...issues],notes:[...notes],lots:rolling.map(l=>{
      // The entry-day threshold was rounded to a cent before later splits.
      const {factor,...batch} = l;
      const activation = lotTarget(l.price*factor,16)/factor, peak = highs.get(l.day) ?? null;
      const stop = peak!==null && peak>=activation ? Math.floor(peak*97+1e-8)/100 : null;
      return {...batch,unitCost:l.cost,cost:l.cost*l.shares,peak,activation,stop,eligible:l.day<today && peak!==null};
    })};
}

export type ResearchBook = ReturnType<typeof researchBook>;
