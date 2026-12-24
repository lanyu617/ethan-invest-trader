import { byAccount } from '../ai/paper-engine';
import { labKeys } from '../ai/strategy-lab';
import type { PaperDetail, PaperOrigin, PaperPoint, Performance } from '../ai/performance-types';
import type { DerivativeState } from '../ai/derivative-types';
import { summarizePerformance } from './performance';
import { summarizeDerivatives } from './derivative-performance';
import { money } from './paper-origin';

// The strategy engines may spend only their own cash. Mark the untouched
// positions once, at report time, without ever adding them to buying power.
function otherValue(p:Pick<PaperPoint,'satellite'>,origin:PaperOrigin) {
  return p.satellite?.value??money(origin.other.reduce((n,x)=>n+x.shares*x.price,0));
}
export function portfolioDetail(d:PaperDetail,origin:PaperOrigin):PaperDetail {
  const value=otherValue(d,origin);
  return {...d,incomplete:d.incomplete || !!origin.other.length && !d.satellite,
    equity:byAccount(k=>money(d.equity[k]+value))};
}
function portfolioPoint(p:PaperPoint,origin:PaperOrigin):PaperPoint {
  const value=otherValue(p,origin);
  const equity=byAccount(k=>money(p.equity[k]+value));
  const utilization=byAccount(k=>equity[k]>0?(p.utilization[k]*p.equity[k]+100*value)/equity[k]:0);
  const missing=!!origin.other.length && !p.satellite;
  const result={...p,initial:origin.initial,equity,utilization,incomplete:p.incomplete || missing};
  if(p.lab) {
    const lab={...p.lab,equity:{...p.lab.equity},otherValue:value,initial:origin.initial,incomplete:p.lab.incomplete || missing};
    for(const k of labKeys) if(lab.equity[k]!=null) lab.equity[k]=money(lab.equity[k]+value);
    result.lab=lab;
  }
  return result;
}

function plus<T extends {equity:number}>(account:T,value:number) {
  return {...account,equity:money(account.equity+value)};
}
export function derivativeDetail(d:DerivativeState,value:number):DerivativeState {
  return {...d,option:plus(d.option,value),future:plus(d.future,value)};
}

export function portfolioReport(base:Performance,origin:PaperOrigin):Performance {
  const points=base.points.map(p=>portfolioPoint(p,origin));
  const details=base.details.map(d=>portfolioDetail(d,origin));
  const report=summarizePerformance({points,details},origin.initial);
  const days=new Map(points.map(p=>[p.day,p]));
  // Hold never trades in snapshot mode, so deducting its original cash
  // yields the complete marked stock portfolio (including TQQQ splits).
  const stocks=(day:string)=>money((days.get(day)?.equity.hold??origin.initial)-origin.cash);
  const gap=(day:string)=>days.get(day)?.incomplete??true;
  const derivatives=base.derivatives && summarizeDerivatives({
    points:base.derivatives.points.map(p=>{
      const value=stocks(p.day),missing=gap(p.day);
      return {...p,equity:{option:money(p.equity.option+value),future:money(p.equity.future+value)},
        incomplete:{option:missing||p.incomplete.option,future:missing||p.incomplete.future}};
    }),
    details:base.derivatives.details.map(d=>derivativeDetail(d,stocks(d.day)))
  },origin.initial);
  const short=base.short && {
    points:base.short.points.map(p=>{
      const value=stocks(p.day),missing=gap(p.day);
      return {...p,equity:{stock:money(p.equity.stock+value),option:money(p.equity.option+value)},
        gaps:{stock:missing||p.gaps.stock,option:missing||p.gaps.option}};
    }),
    details:base.short.details.map(d=>({...d,stock:plus(d.stock,stocks(d.day)),option:plus(d.option,stocks(d.day))}))
  };
  return {...report,derivatives,short,origin};
}
