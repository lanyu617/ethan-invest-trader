import { validSymbol, type Market } from '../portfolio';
import { earlyClose, marketTime } from '../ai/market-clock.mjs';
import { isTradingDay, nextDay, tradingSession } from '../ai/market-session';

// Include early closes and exchange holidays. When the app stays open, a new
// live tick must not be the only surviving record of yesterday's closing price.
export function historyDue(market:Market|null, lastAttempt:number, now:number) {
  const elapsed=now-lastAttempt;
  if(elapsed<60000) return false;
  if(!market) return elapsed>=15*60000;
  let day=nextDay(tradingSession(now).day,-1);
  while(!isTradingDay(day)) day=nextDay(day,-1);
  const close=Date.parse(marketTime(day,earlyClose(day)?13:16));
  if(now<close+60000) return false;
  if(lastAttempt<close || (lastAttempt<close+600000 && now>=close+600000)) return true;
  if(elapsed<15*60000) return false;
  return [market,...Object.values(market.assets??{})].some(q=>
    !!q.marks.length && Date.parse(q.marks.at(-1)!.at)<close);
}

export const marketPageSize=10;
export function currentSymbols(held:string[]) {
  return [...new Set(['TQQQ','QQQ','SPY',...held.filter(validSymbol)])];
}

export type MarketPage = {
  assets?:Record<string,Market>;
  next?:number;
  snapshotAt?:number;
  missing?:string[];
};

// Publish only a fully assembled timeline. A scheduled sync can advance the
// snapshot between two pages, in which case their ordered symbols may differ.
export async function loadMarketPages(read:(offset:number)=>Promise<MarketPage>,isCurrent:()=>boolean) {
  for(let attempt=0;attempt<2;attempt++){
    const page=await read(0) as Market & MarketPage;
    const {next,snapshotAt,missing,...market}=page;
    let offset=next;
    const gaps=new Set(missing);
    while(offset!==undefined && isCurrent()){
      const part=await read(offset);
      if(part.snapshotAt!==snapshotAt) break;
      Object.assign(market.assets??={},part.assets);
      for(const symbol of part.missing??[]) gaps.add(symbol);
      if(part.next!==undefined && part.next<=offset) throw Error('无效的行情分页');
      offset=part.next;
    }
    if(!isCurrent()) return null;
    if(offset===undefined) {
      if(gaps.size && !market.price && !Object.keys(market.assets??{}).length) throw Error('行情暂不可用。');
      return {market,missing:gaps.size};
    }
  }
  throw Error('嘉信账户已更新，请重新刷新行情。');
}
