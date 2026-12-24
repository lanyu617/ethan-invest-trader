import { alertSlot } from './market-alert';
import { tradingSession } from './market-session';

const ny = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

// An alert has a five-minute retry window. A position check needs the actual
// minute, including the four minutes immediately following each alert.
export function minuteSlot(now:number) {
  if(!Number.isFinite(now)) return null;
  const {day,start,end}=tradingSession(now-60000);
  if(now<Date.parse(start) || now>=Date.parse(end)+60000) return null;
  return {day,key:ny.format(now),close:now>=Date.parse(end),end};
}

export type PaperObservation={day:string;slot:string;now:number;minute?:boolean;initialCash?:number;reserve?:number};
type Prior={day:string;slot:string;waitingForOpen?:boolean;now?:number;asOf?:string};

export function observationSlot(t:PaperObservation) {
  const slot=t.minute?minuteSlot(t.now):alertSlot(t.now);
  if(slot?.day!==t.day || slot.key!==t.slot) return null;
  if(t.initialCash!==undefined && (!Number.isFinite(t.initialCash) || t.initialCash<0)) return null;
  if(t.reserve!==undefined && (!Number.isFinite(t.reserve) || t.reserve<0)) return null;
  return slot;
}

// Unsettled proceeds count towards equity but cannot fund a new position.
export function availableCash(cash:number,t:PaperObservation) {
  return Math.max(0,Math.round((cash-(t.reserve??0))*100)/100);
}

export function waitingForOpen(t:Omit<PaperObservation,'now'>,prior?:Prior|null) {
  return prior ? prior.day===t.day && prior.waitingForOpen : t.initialCash!==undefined && t.slot>'09:32';
}

export function idleMinute(t:PaperObservation,prior:Prior|null|undefined,hasPosition:boolean) {
  const alert=alertSlot(t.now);
  // A snapshot first captured after the opening window gets one cash-only row.
  if(!prior) return !waitingForOpen(t) || alert?.key==='09:32';
  const last=prior.now??Date.parse(prior.asOf??'');
  if(!hasPosition || Math.floor(last/60000)===Math.floor(t.now/60000)) return true;
  // An overnight position may still be open while another leg needs the
  // scheduled opening signal. Never move past a pending signal.
  return !!alert && alert.key<='10:30' && (prior.day!==alert.day || prior.slot<alert.key);
}

export function missedCheck(previous:number,t:PaperObservation,monitoring?:boolean) {
  return t.minute || monitoring
    ? Math.floor(t.now/60000)-Math.floor(previous/60000)>1
    : t.now-previous>35*60000;
}
