export interface Entry {id:string;kind:'buy'|'sell'|'dividend'|'split'|'cash'|'cash-out';at:string;price:number;shares:number;fee:number;note:string}
export const isCash = (kind: Entry['kind']) => kind === 'cash' || kind === 'cash-out';
export interface Mark {at:string;price:number}
export interface Market {price:number;at:string;source:string;marks:Mark[];splits:{at:string;ratio:number}[]}
export const beijingDay=(at:string)=>new Date(Date.parse(at)+28800000).toISOString().slice(0,10);
export function validateEntries(input:unknown):Entry[]{
 if(!Array.isArray(input)||input.length>10000)throw Error('成交记录最多 10,000 条。');
 const ids=new Set<string>();
 for(const t of input){
  if(!t||typeof t.id!=='string'||!t.id||ids.has(t.id)||!['buy','sell','dividend','split','cash','cash-out'].includes(t.kind)||typeof t.at!=='string'||!/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(t.at)||!Number.isFinite(Date.parse(t.at))||Date.parse(t.at)>Date.now()+60000||Date.parse(t.at)<Date.parse('2010-02-09T00:00:00Z')||typeof t.note!=='string'||t.note.length>1000)throw Error('记录格式或时间无效（需为 TQQQ 成立后的带时区时间）。');
  for(const k of ['price','shares','fee'])if(!Number.isFinite(t[k])||t[k]<0||t[k]>1e9)throw Error('价格、数量和费用需为有效非负数字。');
  if(t.price<=0||(!isCash(t.kind)&&t.kind!=='dividend'&&t.shares<=0))throw Error('请填写大于零的价格与数量。');
  if(isCash(t.kind)&&(t.shares!==0||t.fee!==0))throw Error('现金记录只填写实际存入或取出的金额。');
  ids.add(t.id);
 }
 return input.map(t=>({id:t.id,kind:t.kind,at:t.at,price:t.price,shares:t.shares,fee:t.fee,note:t.note})).sort((a,b)=>Date.parse(a.at)-Date.parse(b.at)||a.id.localeCompare(b.id));
}
export function book(entries:Entry[],market?:Market|null,until=Infinity){
 let shares=0,cost=0,realized=0,bought=0,fees=0,dividends=0,sold=0,deposits=0,withdrawals=0,cashRecorded=false;
 const first=entries.length?Math.min(...entries.map(t=>Date.parse(t.at))):Infinity;
 const events=[...entries,...(market?.splits??[]).filter(s=>Date.parse(s.at)>first&&!entries.some(t=>t.kind==='split'&&beijingDay(t.at)===beijingDay(s.at))).map(s=>({id:'split-'+s.at,kind:'split' as const,at:s.at,price:s.ratio,shares:1,fee:0,note:''}))].sort((a,b)=>Date.parse(a.at)-Date.parse(b.at)||a.id.localeCompare(b.id));
 for(const t of events){if(Date.parse(t.at)>until)break;
  if(t.kind==='buy'){const payment=t.shares*t.price+t.fee;cost+=payment;bought+=payment;shares+=t.shares;fees+=t.fee;}
  else if(t.kind==='sell'){if(t.shares>shares+1e-7)throw Error('卖出数量超过当时持仓，请补录较早的买入或核对拆股。');const removed=shares?cost*t.shares/shares:0;realized+=t.shares*t.price-t.fee-removed;sold+=t.shares*t.price-t.fee;cost-=removed;shares-=t.shares;fees+=t.fee;if(Math.abs(shares)<1e-7){shares=0;cost=0;}}
  else if(t.kind==='dividend'){dividends+=t.price-t.fee;fees+=t.fee;}
  else if(t.kind==='cash'){deposits+=t.price;cashRecorded=true;}
  else if(t.kind==='cash-out'){withdrawals+=t.price;cashRecorded=true;}
  else if(t.kind==='split')shares*=t.price/t.shares;
 }
 // Older ledgers have no funding records: do not invent an opening balance.
 const cash=cashRecorded||(!bought&&!sold&&!dividends)?deposits-withdrawals-bought+sold+dividends:null;
 return {shares,cost,average:shares?cost/shares:null,realized,bought,fees,dividends,sold,cash,deposits,withdrawals};
}
export function value(entries:Entry[],market:Market|null,mark:Mark|null,until=Infinity){
 const b=book(entries,market,until);const valid=mark&&Date.parse(mark.at)<=until&&!entries.some(t=>Date.parse(t.at)>Date.parse(mark.at)&&Date.parse(t.at)<=until&&(t.kind==='buy'||t.kind==='sell'||t.kind==='split'));
 const unrealized=b.shares===0?0:valid?b.shares*mark!.price-b.cost:null;
 const total=unrealized===null?null:b.realized+b.dividends+unrealized;
 const marketValue=unrealized===null?null:b.cost+unrealized;
 return {...b,unrealized,total,rate:total!==null&&b.bought?total/b.bought*100:null,marketValue,totalAssets:b.cash===null||marketValue===null?null:b.cash+marketValue};
}
export function history(entries:Entry[],market:Market|null){
 if(!entries.length||!market)return [];
 const first=Math.min(...entries.map(t=>Date.parse(t.at)));const marks=[...market.marks,{at:market.at,price:market.price}].filter(m=>Date.parse(m.at)>=first).sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
 const days=new Map<string,ReturnType<typeof value>&{day:string;at:string}>();
 for(const mark of marks)days.set(beijingDay(mark.at),{...value(entries,market,mark,Date.parse(mark.at)),day:beijingDay(mark.at),at:mark.at});
 return [...days.values()];
}
export function periodKey(day:string,period:string){
 if(period==='year')return day.slice(0,4);if(period==='month')return day.slice(0,7);
 if(period==='week'){const d=new Date(day+'T00:00:00Z');d.setUTCDate(d.getUTCDate()-(d.getUTCDay()+6)%7);return d.toISOString().slice(0,10)+' 周';}return day;
}
export function periods(points:ReturnType<typeof history>,period:string,entries:Entry[]){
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
