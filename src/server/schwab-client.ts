import { createHmac } from 'node:crypto';

// All broker requests use a fixed origin. Only the OAuth token endpoint accepts POST.
const base = 'https://api.schwabapi.com';
export const callback = 'https://127.0.0.1:8182';
export type Credentials = { id: string; secret: string };
export type Tokens = { access: string; refresh: string; expires: number; authorized: number };
export class BrokerError extends Error {
  constructor(public kind: 'auth' | 'expired' | 'busy' | 'data' | 'network' | 'config') { super(kind); }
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
  async function send(url: string, options: RequestInit) {
    try {
      return await request(url, { ...options, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(12000) });
    } catch { throw new BrokerError('network'); }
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

  async function snapshot(access: string) {
    const at = Date.now();
    const end = new Date(at).toISOString();
    const since = (days: number) => new Date(at - days * 86400000).toISOString();
    async function get(path: string, query?: Record<string, string>) {
      const url = base + '/trader/v1/accounts' + path + (query ? '?' + new URLSearchParams(query) : '');
      const res = await send(url, { method: 'GET', headers: { Authorization: 'Bearer ' + access } });
      if (res.status === 401) throw new BrokerError('expired');
      if (res.status === 403) throw new BrokerError('auth');
      if (res.status === 429) throw new BrokerError('busy');
      if (!res.ok) throw new BrokerError('network');
      return rows(await res.json());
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
        get('/' + hash + '/transactions', { startDate: since(60), endDate: end, types: 'TRADE' }),
        get('/' + hash + '/orders', { fromEnteredTime: since(180), toEnteredTime: end, maxResults: '5000' }),
      ]);
      const b = row(account.currentBalances);
      if ([b.cashBalance, b.liquidationValue, b.cashAvailableForTrading, b.buyingPower].every(v => num(v) === null))
        throw new BrokerError('data');
      const positions = rows(account.positions ?? []).map(p => ({
        symbol: required(row(p.instrument).symbol), long: num(p.longQuantity), short: num(p.shortQuantity),
        average: num(p.averagePrice), value: num(p.marketValue),
      }));
      const trades = transactions.map(t => {
        if (t.type !== 'TRADE') throw new BrokerError('data');
        const legs = rows(t.transferItems).filter(item => !item.feeType && row(item.instrument).assetType !== 'CURRENCY')
          .map(item => ({ symbol: label(row(item.instrument).symbol), amount: num(item.amount), price: num(item.price) }));
        if (!legs.length) throw new BrokerError('data');
        return { at: time(t.time ?? t.tradeDate), net: num(t.netAmount), status: label(t.status), legs };
      }).sort((a, b) => b.at - a.at);
      return {
        // The last four digits can coincide. Never expose account numbers or broker hashes.
        id: createHmac('sha256', credentials.secret).update('view:' + number).digest('hex').slice(0, 16),
        suffix: number.slice(-4), type: label(account.type),
        cash: num(b.cashBalance), available: num(b.cashAvailableForTrading), buyingPower: num(b.buyingPower),
        liquidation: num(b.liquidationValue), positions, trades,
        orders: openOrders(orders), orderLimitReached: orders.length >= 5000,
      };
    }));
    return { at, accounts: results };
  }
  return { exchange, snapshot };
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
export type Snapshot = Awaited<ReturnType<ReturnType<typeof brokerClient>['snapshot']>>;
