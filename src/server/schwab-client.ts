import { relay } from './schwab-stream';
import { accountMonitor } from './account-monitor';
import { dayReceipts, receiptHistory } from '../ai/broker-orders';
import { readMarkets } from './schwab-data';
import { createHmac } from 'node:crypto';
import { activityBook, activityTypes, reconciliation, type BrokerHistory } from './schwab-history';
import { earlyClose, marketTime, newYorkDay } from '../ai/market-clock.mjs';
import { isTradingDay } from '../ai/market-session';
import { validSymbol, type Bar } from '../portfolio';
import { currentSymbols } from '../lib/market-pages';

// All broker requests use a fixed origin. Only the OAuth token endpoint accepts POST.
const base = 'https://api.schwabapi.com';
export const callback = 'https://127.0.0.1:8182';
export type Credentials = { id: string; secret: string };
export type Tokens = { access: string; refresh: string; expires: number; authorized: number };
export class BrokerError extends Error {
  constructor(public kind: 'auth' | 'expired' | 'busy' | 'data' | 'network' | 'config', public detail?:string) { super(kind); }
}

export function authorizationUrl(id: string, state: string) {
  return base + '/v1/oauth/authorize?' + new URLSearchParams({
    response_type: 'code', client_id: id, redirect_uri: callback, state,
  });
}

type Row = Record<string, unknown>;
function row(v: unknown): Row {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new BrokerError('data');
  return v as Row;
}
function rows(v: unknown) {
  if (!Array.isArray(v)) throw new BrokerError('data');
  return v.map(row);
}
function required(v: unknown) {
  if (typeof v !== 'string' || !v.trim()) throw new BrokerError('data');
  return v;
}
const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : null;
const label = (v: unknown) => typeof v === 'string' ? v.slice(0, 64) : '—';
function time(v: unknown) {
  const date = Date.parse(required(v));
  if (!Number.isFinite(date)) throw new BrokerError('data');
  return date;
}

export function brokerClient(credentials: Credentials, request = fetch) {
  async function send(url: string, options: RequestInit, timeout=12000) {
    try {
      return await request(url, { ...options, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(timeout) });
    } catch (e) {
      throw new BrokerError('network',e instanceof Error && e.name==='TimeoutError'?'请求超时':'连接中断');
    }
  }
  async function exchange(grant: { code: string } | { previous: Tokens }): Promise<Tokens> {
    const previous = 'previous' in grant ? grant.previous : null;
    const body = 'code' in grant
      ? new URLSearchParams({ grant_type: 'authorization_code', code: grant.code, redirect_uri: callback })
      : new URLSearchParams({ grant_type: 'refresh_token', refresh_token: grant.previous.refresh });
    const basic = Buffer.from(credentials.id + ':' + credentials.secret).toString('base64');
    const response = await send(base + '/v1/oauth/token', {
      method: 'POST', headers: { Authorization: 'Basic ' + basic, 'Content-Type': 'application/x-www-form-urlencoded' }, body,
    });
    if (response.status === 429) throw new BrokerError('busy');
    if (response.status === 400 || response.status === 401) throw new BrokerError(previous ? 'auth' : 'config');
    if (!response.ok) throw new BrokerError('network');
    const data = row(await response.json());
    const ttl = num(data.expires_in);
    if (!ttl || ttl < 1) throw new BrokerError('data');
    return {
      access: required(data.access_token), refresh: required(data.refresh_token ?? previous?.refresh),
      expires: Date.now() + ttl * 1000, authorized: previous?.authorized ?? Date.now(),
    };
  }

  async function quoteBatch(access: string, symbols: string[]) {
    const query = new URLSearchParams({ symbols: symbols.join(','), fields: 'quote,regular,extended' });
    const response = await send(base + '/marketdata/v1/quotes?' + query, {
      method: 'GET', headers: { Authorization: 'Bearer ' + access },
    });
    if (!response.ok) throw new BrokerError('network');
    const results = row(await response.json());
    const prices: Record<string, LivePrice> = {};
    for (const symbol of symbols) {
      if (!results[symbol]) continue;
      const item = row(results[symbol]);
      if (!item.quote || (item.symbol && item.symbol !== symbol)) continue;
      const q = row(item.quote), price = num(q.lastPrice), stamp = num(q.tradeTime);
      if (!price || price < 0 || !stamp || stamp < 1e12 || stamp > Date.now() + 60000) continue;
      prices[symbol] = {
        price, at: new Date(stamp).toISOString(), realtime: item.realtime === true &&
          (q.securityStatus===undefined || /^normal$/i.test(String(q.securityStatus))),
        bid: num(q.bidPrice), ask: num(q.askPrice), close: num(q.closePrice), volume: num(q.totalVolume),
      };
    }
    return prices;
  }

  async function quotes(access:string,held:string[],watch=true) {
    const symbols=watch?currentSymbols(held):[...new Set(held.filter(validSymbol))];
    if(symbols.length<=50) return symbols.length?quoteBatch(access,symbols):{};
    const prices:Record<string,LivePrice>={};
    // Preserve useful batches if a later page fails. Missing positions still
    // prevent a plan instead of silently using the last known price.
    for(let i=0;i<symbols.length;i+=50){
      const page=await quoteBatch(access,symbols.slice(i,i+50)).catch(()=>null);
      if(page) Object.assign(prices,page);
    }
    return prices;
  }

  async function snapshot(access: string, prior?: { at?:number;accounts: {id: string; history?: BrokerHistory;lastBalancedAt?:number;mismatch?:string|null}[] }) {
    const at = Date.now();
    const end = new Date(at).toISOString();
    const since = (days: number) => new Date(at - days * 86400000).toISOString();
    async function get(path: string, query?: Record<string, string>) {
      const url = base + '/trader/v1/accounts' + path + (query ? '?' + new URLSearchParams(query) : '');
      // Retry transient failures once, only on idempotent account reads.
      const name=path.endsWith('/orders')?'委托':path.endsWith('/transactions')?'流水':path?'账户列表':'持仓';
      const read = async (timeout:number) => {
        const res=await send(url, { method:'GET', headers:{Authorization:'Bearer '+access} },timeout);
        if (res.status === 401) throw new BrokerError('expired');
        if (res.status === 403) throw new BrokerError('auth');
        if (res.status === 429) throw new BrokerError('busy');
        if (!res.ok) {
          await res.body?.cancel().catch(()=>{});
          if(res.status<500 && res.status!==408) throw new BrokerError('data');
          throw new BrokerError('network','HTTP '+res.status);
        }
        return rows(await res.json().catch(()=>{throw new BrokerError('network','响应中断');}));
      };
      try {return await read(12000);}
      catch(e){
        if(!(e instanceof BrokerError) || e.kind!=='network') throw e;
        await new Promise(resolve=>setTimeout(resolve,450));
        try {return await read(30000);}
        catch(last){
          if(last instanceof BrokerError && last.kind==='network')
            throw new BrokerError('network',name+' · '+last.detail);
          throw last;
        }
      }
    }
    const [numbers, accounts] = await Promise.all([get('/accountNumbers'), get('', { fields: 'positions' })]);
    if (!numbers.length || numbers.length !== accounts.length ||
      new Set(numbers.map(n => n.accountNumber)).size !== accounts.length ||
      new Set(numbers.map(n => n.hashValue)).size !== accounts.length ||
      new Set(accounts.map(a => row(a.securitiesAccount).accountNumber)).size !== accounts.length)
      throw new BrokerError('data');
    const results = await Promise.all(accounts.map(async entry => {
      const account = row(entry.securitiesAccount);
      const number = required(account.accountNumber);
      if (number.length <= 4) throw new BrokerError('data');
      const hash = required(numbers.find(n => n.accountNumber === number)?.hashValue);
      if (!/^[a-zA-Z0-9_-]+$/.test(hash)) throw new BrokerError('data');
      const [transactions, orders] = await Promise.all([
        get('/' + hash + '/transactions', { startDate: since(360), endDate: end, types: activityTypes }),
        get('/' + hash + '/orders', { fromEnteredTime: since(180), toEnteredTime: end, maxResults: '5000' }),
      ]);
      const b = row(account.currentBalances);
      if ([b.cashBalance, b.liquidationValue, b.cashAvailableForTrading, b.buyingPower].every(v => num(v) === null))
        throw new BrokerError('data');
      const positions = rows(account.positions ?? []).map(p => ({
        symbol: required(row(p.instrument).symbol), long: num(p.longQuantity), short: num(p.shortQuantity),
        average: num(p.averagePrice), value: num(p.marketValue),
      }));
      const id = createHmac('sha256', credentials.secret).update('view:' + number).digest('hex').slice(0, 16);
      const previous=prior?.accounts.find(a=>a.id===id);
      const history = activityBook(transactions, credentials.secret, Date.parse(since(360)), previous?.history);
      const {mismatch,differences}=reconciliation(history,num(b.cashBalance),positions,at);
      const lastBalancedAt=mismatch?(previous?.lastBalancedAt??(previous?.mismatch===null?prior?.at:undefined)):at;
      const trades = transactions.filter(t => t.type === 'TRADE' && time(t.time ?? t.tradeDate) >= Date.parse(since(60))).map(t => {
        const legs = rows(t.transferItems).filter(item => !item.feeType && row(item.instrument).assetType !== 'CURRENCY')
          .map(item => ({ symbol: label(row(item.instrument).symbol), amount: num(item.amount), price: num(item.price) }));
        if (!legs.length) throw new BrokerError('data');
        return { at: time(t.time ?? t.tradeDate), net: num(t.netAmount), status: label(t.status), legs };
      }).sort((a, b) => b.at - a.at);
      return {
        // The last four digits can coincide. Never expose account numbers or broker hashes.
        id, history, monitor:accountMonitor(account,transactions,at), mismatch,
        ...(mismatch?{reconciliation:differences}:{}),...(lastBalancedAt?{lastBalancedAt}:{}),
        suffix: number.slice(-4), type: label(account.type),
        cash: num(b.cashBalance), available: num(b.cashAvailableForTrading) ?? num(b.availableFundsNonMarginableTrade), buyingPower: num(b.buyingPower),
        liquidation: num(b.liquidationValue), positions, trades,
        orderFeed: dayReceipts(orders,at), ...(orders.length?{orderHistory:receiptHistory(orders,at)}:{}),
        orders: openOrders(orders), orderLimitReached: orders.length >= 5000,
      };
    }));
    return { at, accounts: results };
  }
  async function dailyCandles(access:string,symbol:string,period:Record<string,string>,timeout?:number) {
    if (!validSymbol(symbol)) throw new BrokerError('data');
    const query = new URLSearchParams({ symbol, periodType: 'year', ...period, frequencyType: 'daily', frequency: '1', needExtendedHoursData: 'false' });
    const res = await send(base + '/marketdata/v1/pricehistory?' + query, {
      method: 'GET', headers: { Authorization: 'Bearer ' + access },
    },timeout);
    if (!res.ok) throw new BrokerError('network');
    const data = row(await res.json());
    if (data.symbol !== symbol || !Array.isArray(data.candles)) throw new BrokerError('data');
    const now=Date.now(),byDay=new Map<string,Bar|null>();
    for(const c of data.candles){
      if(!c || typeof c!=='object' || Array.isArray(c))continue;
      const stamp=num(c.datetime);
      if(stamp===null || !Number.isSafeInteger(stamp) || stamp<1e12 || stamp>now)continue;
      const day = newYorkDay(stamp);
      if(!isTradingDay(day))continue;
      const at = marketTime(day, earlyClose(day) ? 13 : 16);
      const [open, high, low, close, volume] = [c.open,c.high,c.low,c.close,c.volume].map(num);
      if(!open || !high || !low || !close || volume===null || low<=0 || volume<0 ||
        low>Math.min(open,close) || high<Math.max(open,close) || Date.parse(at)>now)continue;
      // Reject conflicting closes for one session instead of picking by row order.
      if(byDay.has(day) && byDay.get(day)?.close!==close)byDay.set(day,null);
      else byDay.set(day,{at,open,high,low,close,volume});
    }
    return [...byDay.values()].filter((bar):bar is Bar=>!!bar).sort((a,b)=>a.at.localeCompare(b.at));
  }
  function daily(access:string,symbol:string,years:2|5|10=2){
    return dailyCandles(access,symbol,{period:String(years)});
  }
  async function dailyRange(access:string,symbol:string,first:string,last:string){
    if(!isTradingDay(first)||!isTradingDay(last)||first>last||Date.parse(last)-Date.parse(first)>3660*86400000)
      throw new BrokerError('data');
    const start=Date.parse(marketTime(first,0)),end=Date.parse(marketTime(last,earlyClose(last)?13:16));
    if(end>Date.now())throw new BrokerError('data');
    // The normal quote and history reads each have 12s. Leave room inside the
    // 30s dashboard deadline for a single targeted retry and serialization.
    const result=await dailyCandles(access,symbol,{startDate:String(start),endDate:String(end)},3500);
    return result.filter(bar=>bar.at.slice(0,10)>=first && bar.at.slice(0,10)<=last);
  }
  function markets(access:string) {
    return readMarkets(async (path,params)=>{
      const r=await send(base+'/marketdata/v1/'+path+'?'+new URLSearchParams(params),{
        method:'GET',headers:{Authorization:'Bearer '+access},
      });
      if(!r.ok) throw new BrokerError('network');
      return r.json();
    });
  }
  async function stream(access:string,held:string[],signal:AbortSignal) {
    const res=await send(base+'/trader/v1/userPreference',{method:'GET',headers:{Authorization:'Bearer '+access}});
    if(!res.ok) throw new BrokerError('network');
    const info=rows(row(await res.json()).streamerInfo)[0];
    if(!info) throw new BrokerError('data');
    return relay(info,access,held,signal);
  }
  return { exchange, snapshot, quotes, daily, dailyRange, markets, stream };
}

const terminal = new Set(['CANCELED', 'CANCELLED', 'FILLED', 'REJECTED', 'EXPIRED', 'REPLACED']);
function openOrders(orders: Row[]) {
  const result = [];
  const pending = [...orders];
  const seen = new Set();
  while (pending.length) {
    const order = pending.pop()!;
    // A filled trigger can still have working children, including OCO groups.
    pending.push(...rows(order.childOrderStrategies ?? []));
    const legs = rows(order.orderLegCollection ?? []);
    if (order.orderStrategyType === 'OCO' && !legs.length) continue;
    const status = required(order.status);
    if (terminal.has(status) || (order.orderId != null && seen.has(order.orderId))) continue;
    seen.add(order.orderId);
    result.push({
      status, kind: label(order.orderType), at: order.enteredTime ? time(order.enteredTime) : null,
      price: num(order.price), stop: num(order.stopPrice), remaining: num(order.remainingQuantity),
      legs: legs.map(leg => ({ symbol: label(row(leg.instrument).symbol), action: label(leg.instruction), quantity: num(leg.quantity) })),
    });
  }
  return result.sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
}
export type LivePrice = { price:number; at:string; realtime:boolean; bid:number|null; ask:number|null; close:number|null; volume:number|null };
export type Snapshot = Awaited<ReturnType<ReturnType<typeof brokerClient>['snapshot']>>;
