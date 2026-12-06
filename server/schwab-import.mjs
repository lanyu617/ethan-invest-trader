import {createHash} from 'node:crypto';
import {validateEntries} from '../src/portfolio.ts';
import {newYorkDayAnchor} from '../src/lib/format.ts';
function money(raw){
 if(raw==null||raw==='')return 0;
 const value=String(raw).trim().replaceAll(',','').replaceAll('$','');
 if(!/^-?\d+(\.\d+)?$/.test(value))throw Error('Unsupported numeric field');
 return Number(value);
}
function date(raw){
 const match=/^(\d{2})\/(\d{2})\/(\d{4})$/.exec(raw);
 if(!match)throw Error('Unsupported trade date');
 const day=`${match[3]}-${match[1]}-${match[2]}`;
 if(new Date(day).toISOString().slice(0,10)!==day)throw Error('Invalid trade date');
 return day;
}
export function parseSchwab(input){
 if(!Array.isArray(input?.BrokerageTransactions)||input.BrokerageTransactions.length>10000)throw Error('Unsupported Schwab export');
 const occurrences=new Map();let sum=0,fees=0;
 const entries=input.BrokerageTransactions.map(row=>{
  const kind={Buy:'buy',Sell:'sell','Wire Received':'cash'}[row.Action];
  if(!kind)throw Error('Unsupported transaction action; import stopped');
  const dates=String(row.Date).split(' as of ');if(dates.length>2)throw Error('Unsupported date format');
  const tradeDate=date(dates.at(-1));const posted=date(dates[0]);
  const amount=money(row.Amount),fee=money(row['Fees & Comm']);sum+=amount;fees+=fee;
  if((kind==='buy'&&amount>=0)||(kind!=='buy'&&amount<=0))throw Error('Transaction amount has unexpected sign');
  const canonical=JSON.stringify([kind,tradeDate,posted,row.Symbol,money(row.Quantity),money(row.Price),fee,amount]);
  const hash=createHash('sha256').update(canonical).digest('hex').slice(0,24);
  const ordinal=(occurrences.get(hash)??0)+1;occurrences.set(hash,ordinal);
  return {id:`schwab-${hash}-${ordinal}`,kind,tradeDate,datePrecision:'day',at:newYorkDayAnchor(tradeDate,kind==='cash'?0:16),price:kind==='cash'?amount:money(row.Price),shares:kind==='cash'?0:money(row.Quantity),fee,
   ...(kind==='cash'?{}:{symbol:row.Symbol,amount:Math.abs(amount)}),note:`Schwab 导入 · 仅交易日期${posted!==tradeDate?` · 入账 ${posted}`:''}`};
 });
 if(Math.abs(sum-money(input.TotalTransactionsAmount))>0.005||Math.abs(fees-money(input.TotalFeesAndCommAmount))>0.005)throw Error('Export totals do not reconcile');
 return validateEntries(entries);
}
