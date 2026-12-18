export interface Entry {id:string;kind:'buy'|'sell'|'dividend'|'split'|'cash'|'cash-out'|'income';at:string;price:number;shares:number;fee:number;note:string;symbol?:string;amount?:number;tradeDate?:string;datePrecision?:'day'}
export const isCash = (kind: Entry['kind']) => kind === 'cash' || kind === 'cash-out';
export const symbolOf = (entry: Entry) => entry.symbol ?? 'TQQQ';
export const validSymbol = (symbol: unknown): symbol is string => typeof symbol==='string'&&/^[A-Z][A-Z0-9.-]{0,9}$/.test(symbol);
export interface Mark {at:string;price:number;symbol?:string}
export interface Bar {at:string;open:number;high:number;low:number;close:number;volume:number}
export interface Market {intraday?:import('./ai/intraday').Intraday;spreadBps?:number|null;dailySource?:'Schwab';price:number;at:string;source:string;marks:Mark[];splits:{at:string;ratio:number;symbol?:string}[];assets?:Record<string,Market>;bars?:Bar[];session?:{start:string;end:string};fetchedAt?:string}
export const beijingDay=(at:string)=>new Date(Date.parse(at)+28800000).toISOString().slice(0,10);
export function validateEntries(input:unknown):Entry[]{
 if(!Array.isArray(input)||input.length>10000)throw Error('成交记录最多 10,000 条。');
 const ids=new Set<string>();
 for(const t of input){
  if(!t||typeof t.id!=='string'||!t.id||ids.has(t.id)||!['buy','sell','dividend','split','cash','cash-out'].includes(t.kind)||typeof t.at!=='string'||!/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(t.at)||!Number.isFinite(Date.parse(t.at))||Date.parse(t.at)>Date.now()+60000||Date.parse(t.at)<Date.parse('2010-02-09T00:00:00Z')||typeof t.note!=='string'||t.note.length>1000)throw Error('记录格式或时间无效（需为 TQQQ 成立后的带时区时间）。');
  for(const k of ['price','shares','fee'])if(!Number.isFinite(t[k])||t[k]<0||t[k]>1e9)throw Error('价格、数量和费用需为有效非负数字。');
  if(t.price<=0||(!isCash(t.kind)&&t.kind!=='dividend'&&t.shares<=0))throw Error('请填写大于零的价格与数量。');
  if(isCash(t.kind)&&(t.shares!==0||t.fee!==0))throw Error('现金记录只填写实际存入或取出的金额。');
  if(t.symbol!==undefined&&!validSymbol(t.symbol))throw Error('证券代码无效。');
  if(t.amount!==undefined&&(!['buy','sell'].includes(t.kind)||!Number.isFinite(t.amount)||t.amount<=0||Math.abs(t.amount-(t.shares*t.price+(t.kind==='buy'?t.fee:-t.fee)))>0.011))throw Error('实际成交金额与价格、数量不一致。');
  if(t.tradeDate!==undefined&&(!/^\d{4}-\d{2}-\d{2}$/.test(t.tradeDate)||!Number.isFinite(Date.parse(t.tradeDate))||t.datePrecision!=='day'))throw Error('交易日期无效。');
  if(t.datePrecision!==undefined&&!t.tradeDate)throw Error('缺少交易日期。');
  ids.add(t.id);
 }
 return input.map(t=>({id:t.id,kind:t.kind,at:t.at,price:t.price,shares:t.shares,fee:t.fee,note:t.note,...(t.symbol?{symbol:t.symbol}:{}),...(t.amount===undefined?{}:{amount:t.amount}),...(t.tradeDate?{tradeDate:t.tradeDate,datePrecision:t.datePrecision}:{})})).sort((a,b)=>Date.parse(a.at)-Date.parse(b.at)||a.id.localeCompare(b.id));
}
export function bookEvents(entries:Entry[],market?:Market|null):Entry[]{
 const first=entries.length?Math.min(...entries.map(t=>Date.parse(t.at))):Infinity;
 const events=[...entries,...(market?.splits??[]).filter(s=>Date.parse(s.at)>first&&!entries.some(t=>t.kind==='split'&&beijingDay(t.at)===beijingDay(s.at))).map(s=>({id:'split-'+s.at,kind:'split' as const,at:s.at,price:s.ratio,shares:1,fee:0,note:''}))].sort((a,b)=>Date.parse(a.at)-Date.parse(b.at)||a.id.localeCompare(b.id));
 return events;
}
type Sale = {entry:Entry; profit:number; cost:number};
function singleBook(entries:Entry[],market?:Market|null,until=Infinity,sales?:Sale[]){
 let shares=0,cost=0,realized=0,bought=0,fees=0,dividends=0,sold=0,deposits=0,withdrawals=0,cashRecorded=false;
 for(const t of bookEvents(entries,market)){if(Date.parse(t.at)>until)break;
  if(t.kind==='buy'){const payment=t.amount??(t.shares*t.price+t.fee);cost+=payment;bought+=payment;shares+=t.shares;fees+=t.fee;}
  else if(t.kind==='sell'){
   if(t.shares>shares+1e-7)throw Error('卖出数量超过当时持仓，请补录较早的买入或核对拆股。');
   const removed=shares?cost*t.shares/shares:0;
   const proceeds=t.amount??(t.shares*t.price-t.fee);
   sales?.push({entry:t,profit:proceeds-removed,cost:removed});
   realized+=proceeds-removed;sold+=proceeds;cost-=removed;shares-=t.shares;fees+=t.fee;
   if(Math.abs(shares)<1e-7){shares=0;cost=0;}
  }
  else if(t.kind==='income')dividends+=t.price;
  else if(t.kind==='dividend'){dividends+=t.price-t.fee;fees+=t.fee;}
  else if(t.kind==='cash'){deposits+=t.price;cashRecorded=true;}
  else if(t.kind==='cash-out'){withdrawals+=t.price;cashRecorded=true;}
  else if(t.kind==='split')shares*=t.price/t.shares;
 }
 // Older ledgers have no funding records: do not invent an opening balance.
 const cash=cashRecorded||(!bought&&!sold&&!dividends)?deposits-withdrawals-bought+sold+dividends:null;
 return {shares,cost,average:shares?cost/shares:null,realized,bought,fees,dividends,sold,cash,deposits,withdrawals};
}
function singleValue(entries:Entry[],market:Market|null,mark:Mark|null,until=Infinity){
 const b=singleBook(entries,market,until);const valid=mark&&Date.parse(mark.at)<=until&&!entries.some(t=>Date.parse(t.at)>Date.parse(mark.at)&&Date.parse(t.at)<=until&&(t.kind==='buy'||t.kind==='sell'||t.kind==='split'));
 const unrealized=b.shares===0?0:valid?b.shares*mark!.price-b.cost:null;
 const total=unrealized===null?null:b.realized+b.dividends+unrealized;
 const marketValue=unrealized===null?null:b.cost+unrealized;
 return {...b,unrealized,total,rate:total!==null&&b.bought?total/b.bought*100:null,marketValue,totalAssets:b.cash===null||marketValue===null?null:b.cash+marketValue};
}
export function marketFor(market:Market|null|undefined,symbol:string):Market|null {
 if(!market)return null;
 if(symbol==='TQQQ')return market.splits.some(s=>s.symbol&&s.symbol!=='TQQQ')?{...market,splits:market.splits.filter(s=>!s.symbol||s.symbol==='TQQQ')}:market;
 return market.assets?.[symbol]??{price:0,at:'',source:'',marks:[],splits:market.splits.filter(s=>s.symbol===symbol)};
}
function groups(entries:Entry[]){
 const result=new Map<string,Entry[]>();
 for(const entry of entries){if(isCash(entry.kind)||entry.kind==='income')continue;const symbol=symbolOf(entry);const list=result.get(symbol)??[];list.push(entry);result.set(symbol,list);}
 return [...result];
}
export function book(entries:Entry[],market?:Market|null,until=Infinity){
 const base=singleBook(entries.filter(e=>isCash(e.kind)||e.kind==='income'),null,until);
 const positions=groups(entries).map(([symbol,rows])=>({symbol,...singleBook(rows,marketFor(market,symbol),until)}));
 for(const p of positions)for(const key of ['shares','cost','realized','bought','fees','dividends','sold'] as const)base[key]+=p[key];
 base.average=positions.length===1?positions[0].average:null;
 const funded=entries.some(e=>isCash(e.kind)&&Date.parse(e.at)<=until);
 base.cash=funded||(!base.bought&&!base.sold&&!base.dividends)?base.deposits-base.withdrawals-base.bought+base.sold+base.dividends:null;
 return {...base,positions};
}
const markSeries=new WeakMap<Market,Mark[]>();
function latestMark(market:Market|null,until:number):Mark|null {
 if(!market)return null;
 let series=markSeries.get(market);
 if(!series){series=[...market.marks,{at:market.at,price:market.price}].filter(m=>m.price>0&&Number.isFinite(Date.parse(m.at))).sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));markSeries.set(market,series);}
 let lo=0,hi=series.length;
 while(lo<hi){const mid=(lo+hi)>>>1;if(Date.parse(series[mid].at)<=until)lo=mid+1;else hi=mid;}
 return series[lo-1]??null;
}
export function value(entries:Entry[],market:Market|null,mark:Mark|null,until=Infinity){
 const b=book(entries,market,until);
 const positions=groups(entries).map(([symbol,rows])=>{
  const quote=marketFor(market,symbol);
  const estimate=mark&&mark.price>0&&(mark.symbol??'TQQQ')===symbol?mark:latestMark(quote,until);
  return {symbol,...singleValue(rows,quote,estimate,until)};
 });
 const known=positions.every(p=>p.unrealized!==null);
 const unrealized=known?positions.reduce((n,p)=>n+p.unrealized!,0):null;
 const total=unrealized===null?null:b.realized+b.dividends+unrealized;
 const marketValue=unrealized===null?null:b.cost+unrealized;
 return {...b,positions,unrealized,total,rate:total!==null&&b.bought?total/b.bought*100:null,marketValue,totalAssets:b.cash===null||marketValue===null?null:b.cash+marketValue};
}
export function history(entries:Entry[],market:Market|null){
 if(!entries.length||!market)return [];
 const first=Math.min(...entries.map(t=>Date.parse(t.at)));
 const quotes=[market,...Object.values(market.assets??{})];
 const timestamps=[...new Set(quotes.flatMap(q=>[...q.marks,{at:q.at,price:q.price}].map(m=>m.at)))].filter(at=>Date.parse(at)>=first).sort((a,b)=>Date.parse(a)-Date.parse(b));
 const days=new Map<string,ReturnType<typeof value>&{day:string;at:string}>();
 for(const at of timestamps)days.set(beijingDay(at),{...value(entries,market,latestMark(market,Date.parse(at)),Date.parse(at)),day:beijingDay(at),at});
 return [...days.values()];
}
type Peak = {amount:number|null; rate:number|null};
function recordPeak(peak:Peak,profit:number|null,cost:number){
 if(profit===null||!Number.isFinite(profit)||!(cost>0))return;
 const rate=profit/cost*100;
 if(peak.amount===null||profit>peak.amount)peak.amount=profit;
 if(peak.rate===null||rate>peak.rate)peak.rate=rate;
}
export function profitPeaks(entries:Entry[],market:Market|null,points=history(entries,market)){
 const floating:Peak={amount:null,rate:null}, realized:Peak={amount:null,rate:null};
 for(const point of points){
  if(point.shares>0)recordPeak(floating,point.unrealized,point.cost);
 }

 // Use each symbol's weighted costs, then replay its sale results in account
 // order. Daily valuations alone would miss sales on the same or unpriced days.
 const sales:Sale[]=[];
 for(const [symbol,rows] of groups(entries))singleBook(rows,marketFor(market,symbol),Infinity,sales);
 sales.sort(({entry:a},{entry:b})=>Date.parse(a.at)-Date.parse(b.at)||a.id.localeCompare(b.id));
 let profit=0, soldCost=0;
 for(const sale of sales){
  profit+=sale.profit;
  soldCost+=sale.cost;
  recordPeak(realized,profit,soldCost);
 }
 return {floating,realized};
}
export function periodKey(day:string,period:string){
 if(period==='year')return day.slice(0,4);if(period==='month')return day.slice(0,7);
 if(period==='week'){const d=new Date(day+'T00:00:00Z');d.setUTCDate(d.getUTCDate()-(d.getUTCDay()+6)%7);return d.toISOString().slice(0,10)+' 周';}return day;
}
export function periods(points:ReturnType<typeof history>,period:string,entries:Entry[]){
 // Open periods accumulate through the latest available valuation; complete refers
 // to valuation coverage, not whether the calendar day/week/month/year has ended.
 const groups=new Map<string,{key:string;pnl:number;rate:number|null;complete:boolean}>();
 for(const p of points){const key=periodKey(p.day,period);let g=groups.get(key);if(!g){g={key,pnl:0,rate:null,complete:true};groups.set(key,g);}
  // Period return uses beginning market value plus gross purchases during the period (not annualized/TWR).
  const earlier=points.filter(x=>periodKey(x.day,period)<key).at(-1);
  const opening=earlier?.marketValue??0;const buys=p.bought-(earlier?.bought??0);
  const start=earlier?.total??0;g.pnl=p.total===null?0:p.total-start;g.rate=p.total!==null&&opening+buys>0?g.pnl/(opening+buys)*100:null;
  const boundary=period==='year'?key+'-01-01':period==='month'?key+'-01':key.slice(0,10);
  const startedHere=entries.length>0&&beijingDay(entries[0].at)>=boundary;
  const hasOpening=earlier&&Date.parse(boundary+'T00:00:00+08:00')-Date.parse(earlier.at)<=4*86400000;
  if(p.total===null||(!startedHere&&!hasOpening))g.complete=false;
 }return [...groups.values()];
}
