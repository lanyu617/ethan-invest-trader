import { minuteGroups, minuteOutcomes, type MinuteStatus } from '../ai/performance-types';
import { earlyClose, marketTime, newYorkDay } from '../ai/market-clock.mjs';
import { isTradingDay } from '../ai/market-session';

const timestamp = (input:unknown) => typeof input==='string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(input) &&
  Number.isFinite(Date.parse(input)) ? input : null;

// Only publish known group names, public result codes and observation times.
// Older RPCs return the last summary but have no history. Never infer its gaps.
export function minuteHealth(input:unknown,now=Date.now()):MinuteStatus|null {
  if(!input || typeof input!=='object') return null;
  const raw=input as Partial<MinuteStatus> & {completed?:unknown};
  if(typeof raw.enabled!=='boolean') return null;
  const at=timestamp(raw.at);
  const status=raw.status==='ok'||raw.status==='partial'||raw.status==='failed'?raw.status:null;
  const summary:MinuteStatus['summary']={},lastSuccess:MinuteStatus['lastSuccess']={};
  for(const key of minuteGroups) {
    const code=raw.summary?.[key];
    if(code && minuteOutcomes.includes(code)) summary[key]=code;
    const last=timestamp(raw.lastSuccess?.[key]);
    if(last) lastSuccess[key]=last;
    else if(at && (code==='saved'||code==='idle'||code==='duplicate')) lastSuccess[key]=at;
  }
  const report:MinuteStatus={at,status,enabled:raw.enabled,summary,lastSuccess};
  if(!at || !Array.isArray(raw.completed)) return report;
  const day=newYorkDay(Date.parse(at));
  if(!isTradingDay(day)) return report;
  const start=Date.parse(marketTime(day,9,30))/60000;
  const close=Date.parse(marketTime(day,earlyClose(day)?13:16))/60000;
  // Give late callbacks the same grace period as the RPC. Include an already
  // observed slot immediately, even if it arrived before the grace period.
  const end=Math.min(close,Math.max(Math.floor((now-75000)/60000),Math.floor(Date.parse(at)/60000)));
  if(end<start) return report;
  const completed=new Set(raw.completed.filter(n=>Number.isSafeInteger(n)&&n>=start&&n<=end));
  report.coverage={day,expected:end-start+1,completed:completed.size};
  return report;
}
