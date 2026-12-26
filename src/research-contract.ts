import { isTradingDay, nextDay } from './ai/market-session';
import { earlyClose, marketTime, newYorkDay } from './ai/market-clock.mjs';
import { labKeys, type LabKey } from './ai/strategy-lab';

type Period = { name:string; n:number; base:number|null; strategy:number|null; wins:number };
export type ResearchSeries = {
  id:LabKey; equity:number; returnPct:number; drawdownPct:number; trades:number; exposurePct:number;
  periods:Period[]; values:[string,number][];
};
export type ResearchSnapshot = {
  schemaVersion:1; kind:'historical'; strategySet:'tqqq-daily'; modelVersion:'1.0.0'; origin:'cash';
  window:21|63|126|252; asOfTradingDay:string; startDay:string; computedAtUtc:string; revision:number;
  inputHash:string; calendarVersion:'nyse-v1'; basis:'split-adjusted'; series:ResearchSeries[];
};

function check(ok:unknown): asserts ok {
  if (!ok) throw Error('无效的研究摘要');
}
function exact(obj:unknown, names:string) {
  const fields = names.split(' ');
  check(obj && typeof obj === 'object' && !Array.isArray(obj) &&
    Object.keys(obj).length === fields.length && fields.every(k=>Object.hasOwn(obj,k)));
}
const equal = (a:number, b:number) => Number.isFinite(a) && Math.abs(a-b)<1e-8;
const dayOk = (d:string) => typeof d === 'string' && d >= '2025-01-01' && d <= '2027-12-31' && isTradingDay(d);
const cutoff = (d:string) => Date.parse(marketTime(d,earlyClose(d)?13:16,20));
const groups = ['急跌反弹','上涨','下跌','震荡'];

// Verify the displayed market breakdown against the received balances.
// No signals, prices or positions are needed to perform this check.
function validateGroups(line:ResearchSeries, benchmark:ResearchSeries) {
  const bins = groups.map(()=>({ n:0, base:0, strategy:0, wins:0 }));
  for (let end=line.values.length; end>0; end-=21) {
    const start = benchmark.values[end-22]?.[1] ?? 10000;
    const finish = benchmark.values[end-1][1];
    const low = Math.min(...benchmark.values.slice(end-21,end).map(p=>p[1]));
    const base = 100*(finish/start-1);
    const strategy = 100*(line.values[end-1][1]/(line.values[end-22]?.[1] ?? 10000)-1);
    const bin = bins[low<=start*0.9 && finish>=low*1.1 ? 0 : base>=5 ? 1 : base<=-5 ? 2 : 3];
    bin.n++;
    bin.base+=base;
    bin.strategy+=strategy;
    if (strategy>base) bin.wins++;
  }
  for (const [j,p] of line.periods.entries()) {
    exact(p,'name n base strategy wins');
    const b=bins[j];
    check(p.name===groups[j] && p.n===b.n && p.wins===b.wins);
    check(b.n===0 ? p.base===null && p.strategy===null :
      p.base!==null && p.strategy!==null && equal(p.base,b.base/b.n) && equal(p.strategy,b.strategy/b.n));
  }
}

export function parseResearchSnapshot(value:unknown): ResearchSnapshot {
  exact(value,'schemaVersion kind strategySet modelVersion origin window asOfTradingDay startDay computedAtUtc revision inputHash calendarVersion basis series');
  const s = value as ResearchSnapshot;
  check(s.schemaVersion===1 && s.kind==='historical' && s.strategySet==='tqqq-daily' &&
    s.modelVersion==='1.0.0' && s.origin==='cash' && s.calendarVersion==='nyse-v1' &&
    s.basis==='split-adjusted' && [21,63,126,252].includes(s.window) &&
    typeof s.inputHash==='string' && /^[0-9a-f]{64}$/.test(s.inputHash) &&
    Number.isSafeInteger(s.revision) && s.revision>=1 && s.revision<=2147483647);
  check(dayOk(s.asOfTradingDay) && dayOk(s.startDay) && typeof s.computedAtUtc==='string' &&
    Date.parse(s.computedAtUtc)>=cutoff(s.asOfTradingDay) &&
    new Date(s.computedAtUtc).toISOString()===s.computedAtUtc);
  const days = [s.startDay];
  while (days.length < s.window) {
    let d = nextDay(days[days.length-1]);
    while (!isTradingDay(d)) d = nextDay(d);
    days.push(d);
  }
  check(days.at(-1)===s.asOfTradingDay && Array.isArray(s.series) && s.series.length===labKeys.length);
  for (const [i,line] of s.series.entries()) {
    exact(line,'id equity returnPct drawdownPct trades exposurePct periods values');
    check(line.id===labKeys[i] && Array.isArray(line.values) && line.values.length===s.window &&
      Number.isInteger(line.trades) && line.trades>=0 && line.trades<=s.window &&
      Number.isFinite(line.exposurePct) && line.exposurePct>=0 && line.exposurePct<=100.01);
    let peak=10000, dd=0;
    for (const [j,p] of line.values.entries()) {
      check(Array.isArray(p) && p.length===2 && p[0]===days[j] && Number.isFinite(p[1]) &&
        p[1]>0 && p[1]<=1e12 && Math.round(p[1]*100)/100===p[1]);
      peak=Math.max(peak,p[1]);
      dd=Math.min(dd,100*(p[1]/peak-1));
    }
    check(line.equity===line.values.at(-1)?.[1] && equal(line.returnPct,100*(line.equity/10000-1)) &&
      equal(line.drawdownPct,dd) && Array.isArray(line.periods) && line.periods.length===groups.length);
    validateGroups(line,s.series[0]);
  }
  return s;
}

export function researchFresh(s:ResearchSnapshot, nowMs:number):boolean {
  if (!Number.isFinite(nowMs) || Date.parse(s.computedAtUtc)>nowMs+180000) return false;
  let d=newYorkDay(nowMs);
  if (d<'2025-01-01' || d>'2027-12-31') return false;
  if (nowMs<cutoff(d)) d=nextDay(d,-1);
  while (!isTradingDay(d)) d=nextDay(d,-1);
  return d===s.asOfTradingDay;
}
