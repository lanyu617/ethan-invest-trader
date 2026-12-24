import type { DerivativePerformance } from './derivative-types';

export const accounts = ['hold','rules','ai'] as const;
export type PaperAccount = (typeof accounts)[number];
export type Balances<T> = Record<PaperAccount,T>;
export interface PaperPoint {
  lab?:import('./strategy-lab').LabPoint;
  day:string;
  price:number;
  equity:Balances<number>;
  closed:boolean;
  incomplete:boolean;
  impact:number|null;
  reviewCostMicros?:number;
  canceledFills?:{shares:number;basis:number;count:number};
  splitRatio?:number;
  reviewed:boolean;
  deferred:boolean;
  utilization:Balances<number>;
  trades:Balances<number>;
}
export interface PaperOrder {
  account:PaperAccount;
  side:'buy'|'sell';
  kind:'core'|'market'|'limit'|'stop';
  price:number|null;
  shares:number;
  placedAt:string;
  status:'open'|'expired'|'filled'|'canceled'|'unknown';
  fill?:{at:string;price:number;fee:number};
  ifKept?:{at:string;price:number;fee:number;impact:number}|null;
}
export interface PaperDetail {
  day:string;
  asOf:string;
  version:string;
  price:number;
  closed:boolean;
  incomplete:boolean;
  note:string;
  decision:null|{
    at:string;
    costMicros?:number;
    verdict:'observe'|'consider'|'avoid'|'skipped'|'failed'|'disabled'|'unavailable';
    reason:string;
    model:string;
    applied:boolean;
    canceled:number;
  };
  impact:number|null;
  orders:PaperOrder[];
  cash:Balances<number>;
  shares:Balances<number>;
  equity:Balances<number>;
}
export interface Performance {
  short?:import('./intraday-paper').ShortHistory|null;
  derivatives?:DerivativePerformance|null;
  initial:number;
  version:string;
  points:PaperPoint[];
  details:PaperDetail[];
  metrics:Balances<{
    equity:number;
    returnPct:number;
    drawdownPct:number;
    utilizationPct:number;
    trades:number;
  }>;
  attribution:{
    reviews:number;
    deferrals:number;
    avoided:number;
    missed:number;
    avoidedUsd:number;
    missedUsd:number;
    difference:number;
  };
  evaluation?:import('../server/performance').Evaluation;
  gaps:number;
}
