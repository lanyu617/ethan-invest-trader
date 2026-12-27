import { newYorkDay } from '../ai/market-clock.mjs';
import { bookEvents, history, isCash, marketFor, symbolOf, tradeDay,
  type Entry, type Market, type Sale, type value } from '../portfolio';

type Balance=ReturnType<typeof value>;

// Match a filtered sale against the entire book. A buy outside the filter
// still contributes to its cost basis. Broker net amounts already include fees.
export function transactionTotals(entries:Entry[],sales:ReadonlyMap<string,Sale>){
  let bought=0,sold=0,fees=0,realized=0,income=0,netFunding=0;
  for(const t of entries){
    fees+=t.fee;
    if(t.kind==='buy')bought+=t.amount??t.shares*t.price+t.fee;
    if(t.kind==='sell'){
      sold+=t.amount??t.shares*t.price-t.fee;
      realized+=sales.get(t.id)!.profit;
    }
    if(t.kind==='dividend'||t.kind==='income')income+=t.price-t.fee;
    if(isCash(t.kind))netFunding+=t.kind==='cash'?t.price:-t.price;
  }
  return {bought,sold,fees,realized,income,netFunding,net:realized+income,cashChange:netFunding+income+sold-bought};
}

export interface TradeRound {
  symbol:string;
  index:number;
  start:string;
  end:string|null;
  days:number;
  rows:Entry[];
  pnl:number|null;
  rate:number|null;
  totals:ReturnType<typeof transactionTotals>;
}

// Use the same event ordering, explicit split precedence and zero tolerance
// as the portfolio ledger. No dates are inferred for dividends paid when flat.
export function tradeRounds(entries:Entry[],market:Market,balance:Balance,sales:ReadonlyMap<string,Sale>,today=newYorkDay(Date.now())){
  const grouped=new Map<string,Entry[]>();
  for(const t of entries){
    if(isCash(t.kind)||t.kind==='income')continue;
    const symbol=symbolOf(t);
    if(!grouped.has(symbol))grouped.set(symbol,[]);
    grouped.get(symbol)!.push(t);
  }
  const rounds:TradeRound[]=[];
  for(const {symbol,unrealized} of balance.positions){
    const events=bookEvents(grouped.get(symbol)??[],marketFor(market,symbol));
    let rows:Entry[]=[],shares=0,index=0;
    function finish(end:string|null){
      const start=tradeDay(rows[0]);
      const totals=transactionTotals(rows,sales);
      const pnl=end?totals.net:unrealized===null?null:totals.net+unrealized;
      const days=Math.max(0,Math.round((Date.parse(end??today)-Date.parse(start))/86400000));
      rounds.push({symbol,index:++index,start,end,days,rows,pnl,totals,
        rate:pnl===null||!totals.bought?null:pnl/totals.bought*100});
      rows=[];
    }
    for(const t of events){
      if(!rows.length&&t.kind!=='buy')continue;
      rows.push(t);
      if(t.kind==='buy')shares+=t.shares;
      if(t.kind==='split')shares*=t.price/t.shares;
      if(t.kind==='sell'){
        shares-=t.shares;
        if(Math.abs(shares)<1e-7){
          shares=0;
          finish(tradeDay(t));
        }
      }
    }
    if(rows.length)finish(null);
  }
  return rounds.sort((a,b)=>Date.parse(b.rows.at(-1)!.at)-Date.parse(a.rows.at(-1)!.at)
    ||b.index-a.index||a.symbol.localeCompare(b.symbol));
}

export function securityHistory(symbol:string,entries:Entry[],market:Market){
  const quote=marketFor(market,symbol);
  const trades=entries.filter(e=>!isCash(e.kind)&&e.kind!=='income'&&symbolOf(e)===symbol);
  const first=trades.length?tradeDay(trades[0]):'';
  const byDay=new Map<string,Entry[]>();
  for(const trade of trades){
    const day=tradeDay(trade);
    if(!byDay.has(day))byDay.set(day,[]);
    byDay.get(day)!.push(trade);
  }
  const marks=new Map<string,{at:number;price:number}>();
  for(const q of quote?.marks??[]){
    const at=Date.parse(q.at);
    if(!Number.isFinite(at)||!(q.price>0))continue;
    const day=newYorkDay(at);
    const prev=marks.get(day);
    if(!prev||prev.at<at)marks.set(day,{at,price:q.price});
  }
  // Reuse the account timeline for splits, prior closes, and missing prices.
  // A missing quote must not be replaced by the price of a fill.
  const liveAt=Date.parse(quote?.at??'');
  const liveDay=Number.isFinite(liveAt)?newYorkDay(liveAt):null;
  const points=history(entries,market,true);
  const series=points.flatMap(p=>{
    if(p.day<first)return [];
    const holding=p.positions.find(position=>position.symbol===symbol);
    if(!holding)return [];
    const mark=marks.get(p.day);
    const until=Date.parse(p.at);
    const live=quote&&quote.price>0&&liveDay===p.day&&liveAt<=until&&(!mark||liveAt>mark.at||mark.at>until);
    const observed=live?quote.price:mark&&mark.at<=until?mark.price:null;
    // A later event on a different symbol may put the day's final ledger
    // timestamp past the close. Retain this holding's own valuation cutoff.
    const price=holding.shares&&observed!==null?
      holding.marketValue===null?null:holding.marketValue/holding.shares:observed;
    const events=byDay.get(p.day)??[];
    return [{day:p.day,price,average:holding.average,shares:holding.shares,events,total:holding.total}];
  });
  const latest=series.at(-1),prior=series.at(-2);
  const covered=prior&&latest?Date.parse(latest.day)-Date.parse(prior.day)<=4*86400000:latest?.day===first;
  const daily=!covered||latest?.total==null||prior?.total===null?null:latest.total-(prior?.total??0);
  return {trades,series,daily,day:latest?.day};
}
