import { hasPeriodOpening, isCash, symbolOf, tradeDay, type Entry, type Sale } from '../portfolio';
import { reviewPeriod, tradeStats } from './portfolio-review';
import { capitalReturn, fundedRate, timeWeighted, type Valuation } from './portfolio-returns';
import { beijingTime } from './format';

export type ReportWindow='day'|'month'|'year'|'all';
export const windowNames={day:'日报',month:'月报',year:'年报',all:'全部'} as const;
export function reportKeys(points:Valuation[],scope:ReportWindow){
  const size={day:10,month:7,year:4,all:0}[scope];
  return [...new Set(points.map(p=>p.day.slice(0,size)))].reverse();
}

// Compare cumulative P&L per symbol at the two boundaries. This includes
// prior holdings without charging earlier realized gains to the new period.
export function investmentReport(entries:Entry[],sales:Sale[],points:Valuation[],key:string){
  const subset=points.filter(p=>p.day.startsWith(key));
  const last=subset.at(-1);
  if(!last||!entries.length)return null;
  const first=tradeDay(entries[0]);
  const start=key.length===4?key+'-01-01':key.length===7?key+'-01':key||first;
  const prior=points.findLast(p=>p.day<start);
  const valid=hasPeriodOpening(prior,start,first);
  const flow=reviewPeriod(entries,sales,start,last.day);
  const bySymbol=new Map<string,Sale[]>();
  for(const sale of flow.sold){
    const symbol=symbolOf(sale.entry);
    const list=bySymbol.get(symbol)??[];
    list.push(sale);
    bySymbol.set(symbol,list);
  }
  const total=valid&&last.total!==null?last.total-(prior?.total??0):null;
  const weight=(n:number|null)=>total!==null&&Math.abs(total)>=.005&&n!==null?n/total*100:null;
  const opening=new Map(prior?.positions.map(p=>[p.symbol,p]));
  const rows=last.positions.flatMap(p=>{
    const prev=opening.get(p.symbol);
    if(!p.shares && !prev?.shares && p.bought===(prev?.bought??0) && p.dividends===(prev?.dividends??0))return [];
    const pnl=!valid||prev?.total===null||p.total===null?null:p.total-(prev?.total??0);
    const realized=p.realized-(prev?.realized??0);
    const dividends=p.dividends-(prev?.dividends??0);
    return [{symbol:p.symbol,closed:!p.shares,pnl,realized,dividends,fees:p.fees-(prev?.fees??0),
      contribution:weight(pnl),change:pnl===null?null:pnl-realized-dividends,stats:tradeStats(bySymbol.get(p.symbol)??[])}];
  }).sort((a,b)=>(b.pnl??-Infinity)-(a.pnl??-Infinity)||a.symbol.localeCompare(b.symbol));
  const neutral=flow.rows.reduce((s,e)=>s+(e.kind==='income'?e.price:0),0);
  const net=last.deposits-last.withdrawals-(prior?.deposits??0)+(prior?.withdrawals??0);
  const twr=valid?timeWeighted(subset,prior).at(-1)??null:null;
  return {
    start:start<first?first:start,end:last.day,rows,flow,total,net,neutral,neutralWeight:weight(neutral),
    days:subset.length,gaps:subset.filter(p=>p.total===null).length,lastAssets:last.totalAssets,
    nav:valid?capitalReturn(prior,last):null,twr,
    xirr:valid?fundedRate(entries,start,last.day,last.totalAssets,prior,last.at):null,
    change:total===null?null:total-flow.realized-flow.income,
  };
}

export interface TradeFilters {
  from:string;to:string;symbol:string;direction:string;outcome:string;
}
export const defaultFilters:TradeFilters={from:'',to:'',symbol:'',direction:'',outcome:''};
const labels={buy:'买入',sell:'卖出',dividend:'分红',income:'分红或调整',split:'拆股',cash:'入金','cash-out':'出金'};

export function filterTransactions(entries:Entry[],sales:Map<string,Sale>,group:string,query:string,filters:TradeFilters){
  const text=query.trim().toUpperCase();
  const {from,to,symbol,direction,outcome}=filters;
  return entries.filter(t=>{
    const money=isCash(t.kind)||t.kind==='income';
    if(group==='cash'&&!money||group==='trades'&&money||direction&&t.kind!==direction)return false;
    const code=money?'USD':symbolOf(t);
    if(symbol&&(money||symbol!==code))return false;
    if(from||to){
      const day=tradeDay(t);
      if(from&&day<from||to&&day>to)return false;
    }
    if(outcome){
      const sale=sales.get(t.id);
      if(!sale || outcome!==(sale.profit>=.005?'profit':sale.profit<=-.005?'loss':'flat'))return false;
    }
    return !text||[code,labels[t.kind],tradeDay(t),t.tradeDate??beijingTime(t.at)]
      .some(s=>s.toUpperCase().includes(text));
  }).reverse();
}
