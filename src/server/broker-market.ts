import { minuteSummary } from '../ai/intraday';
import { market as localMarket } from '../../server/market.mjs';
import { withQuote, type Prices } from '../lib/broker-portfolio';
import type { Market } from '../portfolio';
import { cloudSchwab, type SchwabView } from './schwab';

export type MarketSource = (args: { symbol: string; force?: boolean; intraday?:boolean }) => Promise<Market>;
export type Source = { market: MarketSource; broker?: SchwabView; historical?:(symbol:string,force?:boolean)=>Promise<Market> };

export async function brokerMarket(offset?:number,requested?:string[]): Promise<Source> {
  if (!process.env.SUPABASE_URL && process.env.NODE_ENV !== 'production') return { market: localMarket };
  return schwabSource(await cloudSchwab().feed(undefined,offset,requested));
}

// A missing Schwab quote stays missing. The independent paper accounts have their own feeds.
export function schwabSource({ view, prices, daily, minutes }: Awaited<ReturnType<ReturnType<typeof cloudSchwab>['feed']>>, clock=Date.now): Source {
  const quotes: Prices = prices;
  return {
    broker: view,
    async historical(symbol,force) {
      if(!daily) throw Error('嘉信历史行情暂不可用');
      const marks=(await daily(symbol,force)).map(({at,close})=>({at,price:close}));
      const last=marks.at(-1);
      if(!last) throw Error('嘉信历史行情暂不可用');
      return {...last,marks,splits:[],source:'嘉信历史收盘',dailySource:'Schwab'};
    },
    async market({ symbol, intraday, force }) {
      const live = quotes[symbol];
      if (!live || !daily) throw Error('嘉信报价暂不可用');
      const now=clock();
      const [bars,summary]=await Promise.all([daily(symbol,force).catch(()=>[]),
        intraday && ['TQQQ','QQQ'].includes(symbol) && live.realtime
          ? minutes?.(symbol,now-10*86400000,now).then(rows=>minuteSummary(rows,now)).catch(()=>null):null]);
      const spreadBps=live.bid && live.ask && live.ask>=live.bid ? Math.round((live.ask-live.bid)*200000/(live.ask+live.bid))/10:null;
      const marks = bars.map(({at, close}) => ({at, price:close}));
      return { ...withQuote(null, live, now)!, marks, bars, dailySource:'Schwab', ...(summary?{intraday:summary,spreadBps}:{}) };
    },
  };
}
