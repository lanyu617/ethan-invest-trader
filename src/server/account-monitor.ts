import { newYorkDay } from '../ai/market-clock.mjs';

type Row = Record<string,unknown>;
const num=(v:unknown)=>typeof v==='number' && Number.isFinite(v)?v:null;
const bool=(v:unknown)=>typeof v==='boolean'?v:null;

function expiration(raw:unknown,symbol:string) {
  const occ=/([0-9]{6})[CP]\d{8}$/.exec(symbol)?.[1];
  const day=typeof raw==='string' && /^\d{4}-\d\d-\d\d/.test(raw)?raw.slice(0,10):
    occ?'20'+occ.slice(0,2)+'-'+occ.slice(2,4)+'-'+occ.slice(4):null;
  return day && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().startsWith(day)?day:null;
}

export function accountMonitor(account:Row, transactions:Row[], at:number) {
  const b=account.currentBalances as Row, initial=(account.initialBalances??{}) as Row;
  const equity=num(b.equity), maintenance=num(b.maintenanceRequirement);
  const day=newYorkDay(at);
  const options=((account.positions??[]) as Row[]).flatMap(p=>{
    const i=p.instrument as Row;
    if(i.assetType!=='OPTION') return [];
    const symbol=String(i.symbol).slice(0,64);
    const expiry=expiration(i.expirationDate,symbol);
    const dte=expiry?(Date.parse(expiry)-Date.parse(day))/86400000:null;
    return [{symbol,expiry,dte,long:num(p.longQuantity),short:num(p.shortQuantity),value:num(p.marketValue)}];
  }).sort((a,b)=>(a.dte??Infinity)-(b.dte??Infinity));
  // Count only explicitly named, posted margin interest. Neither accruedInterest
  // nor generic dividend/interest cash movements identify financing costs.
  const charges=transactions.flatMap(t=>{
    if(t.status!=='VALID' || !['DIVIDEND_OR_INTEREST','JOURNAL','CASH_DISBURSEMENT'].includes(String(t.type)) ||
        !/\b(?:MARGIN (?:LOAN )?INT(?:EREST)?|MARGIN DEBIT INTEREST)\b/i.test(String(t.description))) return [];
    const time=Date.parse(String(t.time??t.tradeDate)),amount=num(t.netAmount);
    return amount!=null && amount<0 && time<=at && time>=at-30*86400000?[{time,amount:-amount}]:[];
  });
  const level=account.optionLevel??account.optionsLevel;
  return {
    closingOnly:bool(account.isClosingOnlyRestricted), inCall:bool(initial.isInCall),
    equity, equityPct:num(b.equityPercentage), maintenance,
    excess:equity!=null && maintenance!=null?equity-maintenance:null,
    maintenanceCall:num(b.maintenanceCall),regTCall:num(b.regTCall),dayCall:num(initial.dayTradingBuyingPowerCall),
    equityCall:num(initial.dayTradingEquityCall), marginBalance:num(b.marginBalance),funds:num(b.availableFunds),
    intraday:num(b.intradayBuyingPowerAmount)??num(b.dayTradingBuyingPower),
    accrued:num(b.accruedInterest),interest:charges.length?charges.reduce((n,r)=>n+r.amount,0):null,
    optionLevel:typeof level==='string' && /^(?:LEVEL[ _-]?)?[0-4]$/.test(level)?level:
      Number.isInteger(level) && Number(level)>=0 && Number(level)<=4?String(level):null,
    longValue:num(b.longOptionMarketValue),shortValue:num(b.shortOptionMarketValue),options,
  };
}
