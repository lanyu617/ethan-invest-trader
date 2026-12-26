import type { PaperObservation } from './derivative-clock';

export const derivativeKeys = ['option','future'] as const;
export type DerivativeKey = (typeof derivativeKeys)[number];
export type Direction = 'long'|'short';
export type OptionQuote = {
  kind:'option'; symbol:string; right:'call'|'put'; strike:number; expiry:string;
  at:string;
} & ({last:number; bid?:never; ask?:never}|{last?:never; bid:number; ask:number});
export type FutureQuote = {
  kind:'future'; symbol:string; expiry:string; at:string; price:number; bid?:number; ask?:number;
};
export type InstrumentQuote = OptionQuote|FutureQuote;
export type DerivativeTick = PaperObservation & {
  qqq:{at:string;price:number;source?:'minute'}|null;
  option:OptionQuote|null; future:FutureQuote|null;
  oppositeOption?:OptionQuote|null;
};
export type DerivativePosition = {
  direction:Direction; quote:InstrumentQuote; entry:number; openedAt:string;
};
export type DerivativeFill = {
  action:'open'|'close'; direction:Direction; symbol:string; at:string;
  quoteAt:string; price:number; fee:number; reason:string; pnl:number|null;
};
export type DerivativeAccount = {
  cash:number; equity:number; position:DerivativePosition|null;
  note:string; incomplete:boolean; fills:DerivativeFill[];
};
export type PairedResults = Partial<Record<DerivativeKey,{trend:number;reversal:number}>>;
export type DerivativeState = {
  day:string; slot:string; asOf:string; closed:boolean;
  waitingForOpen?:boolean; monitoring?:boolean;
  anchor:{at:string;price:number}|null; changePct:number|null;
  direction:Direction|null; signalAt:string|null;
  option:DerivativeAccount; future:DerivativeAccount;
  paired?:PairedResults;
};
export type DerivativePoint = {
  fees?:Record<DerivativeKey,number>;
  day:string; closed:boolean; equity:Record<DerivativeKey,number>;
  incomplete:Record<DerivativeKey,boolean>; trades:Record<DerivativeKey,number>;
  paired?:PairedResults;
};
export type DerivativePerformance = {
  initial:number; points:DerivativePoint[]; details:DerivativeState[];
  metrics:Record<DerivativeKey,{
    equity:number; returnPct:number; drawdownPct:number; trades:number; gaps:number;
  }>;
};
