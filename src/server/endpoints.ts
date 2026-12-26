import { login, logout, session } from '../../server/auth.mjs';
import { store } from '../../server/store.mjs';
import { brokerMarket, type Source } from './broker-market';
import { currentSymbols, marketPageSize, marketScope } from '../lib/market-pages';
import type { Market } from '../portfolio';
import { HttpError } from '../../server/config.mjs';
import { decodeState, freshState, type AppState } from '../core';
import { validSymbol, symbolOf, isCash, type Entry } from '../portfolio';
import { body, endpoint, sameOrigin } from './http';
const cookieRequest = (request: Request) => ({ headers: { cookie: request.headers.get('cookie') || '' } });
const cookieResponse = (headers: Headers) => ({ setHeader: (key: string, value: string) => headers.set(key, value) });
export const authEndpoint = endpoint(async (request, headers) => {
  if (request.method === 'GET') return session(cookieRequest(request));
  if (request.method === 'POST') {
    sameOrigin(request);
    const data = await body(request, 4096) as { username?: unknown; password?: unknown } | null;
    if (!data || typeof data.username !== 'string' || typeof data.password !== 'string' || data.username.length > 100 || data.password.length > 256) throw new HttpError(400, '请输入账号和密码。');
    return login(data.username, data.password, cookieResponse(headers));
  }
  if (request.method === 'DELETE') { sameOrigin(request); await logout(cookieRequest(request), cookieResponse(headers)); return { ok: true }; }
  headers.set('Allow', 'GET, POST, DELETE'); throw new HttpError(405, '不支持此操作。');
});
// Allowlist the only fields used across sessions in the connected workspace.
export function cloudSettings(state: AppState) {
  return { ...freshState(), preferences: state.preferences, reviewNote: state.reviewNote, strategy: state.strategy };
}
export const stateEndpoint = endpoint(async (request, headers) => {
  await session(cookieRequest(request));
  if (request.method === 'GET') {
    const saved = await store('state_get');
    if (!process.env.SUPABASE_URL) return saved;
    return { version:saved.version, brokerOnly:true, state:cloudSettings(saved.state ?? freshState()) };
  }
  if (request.method === 'PUT') {
    sameOrigin(request);
    const data = await body(request) as { version?: unknown; state?: unknown } | null;
    if (!data || typeof data.version !== 'number' || !Number.isSafeInteger(data.version) || data.version < 0) throw new HttpError(400, '记录版本无效。');
    let state; try { state = decodeState(JSON.stringify(data.state)); } catch { throw new HttpError(400, '记录格式无效。'); }
    if (process.env.SUPABASE_URL) state = cloudSettings(state);
    const result = await store('state_save', { expected_version: data.version, new_state: state });
    if (!result) throw new HttpError(409, '其他窗口已更新记录，请重新载入后再操作。');
    return result;
  }
  headers.set('Allow', 'GET, PUT'); throw new HttpError(405, '不支持此操作。');
});
export async function marketPage({market,broker,historical}:Source,offset:number,local:Entry[]=[],repair?:string[]) {
  const accounts=broker?.snapshot?.accounts??[];
  const items=broker?accounts.flatMap(a=>a.history?.entries??[]):local;
  const active=new Set(currentSymbols(accounts.flatMap(a=>a.positions.map(p=>p.symbol))));
  const traded=items.filter(e=>!isCash(e.kind)&&e.kind!=='income').map(symbolOf).filter(validSymbol);
  const all=[...new Set([...active,...traded])];
  const symbols=repair?all.filter(s=>repair.includes(s)):all.slice(offset,offset+marketPageSize);
  if(repair && (!broker || symbols.length!==repair.length)) throw new HttpError(409,'嘉信账户已更新，请重新刷新行情。');
  const results=await Promise.allSettled(symbols.map(async symbol=>{
    if(historical && !active.has(symbol))return historical(symbol,!!repair);
    try { return await market({symbol,force:!!repair}); }
    catch(error) {
      // A temporary live-quote outage need not erase completed sessions.
      if(!historical)throw error;
      return historical(symbol,!!repair);
    }
  }));
  const assets:Record<string,Market>={},missing:string[]=[];
  results.forEach((result,i)=>{
    const symbol=symbols[i];
    if(result.status==='rejected') {missing.push(symbol);return;}
    // Only closes are needed on the phone. Keep full OHLCV server-side.
    const {bars,...compact}=result.value;
    void bars;
    assets[symbol]=compact;
    if(broker && (!compact.marks.length || (active.has(symbol)&&compact.source==='嘉信历史收盘'))) missing.push(symbol);
  });
  const next=!repair && offset+marketPageSize<all.length?offset+marketPageSize:undefined;
  if(!offset && !next && results.every(r=>r.status==='rejected')) throw new HttpError(503,'行情暂不可用，请稍后刷新。');
  const root=assets.TQQQ??{price:0,at:'',source:'TQQQ 行情暂不可用',marks:[],splits:[]};
  delete assets.TQQQ;
  return {...(!offset?root:{}),assets,next,snapshotAt:broker?.snapshot?.at,scope:broker?marketScope(broker):undefined,missing};
}

export const marketEndpoint = endpoint(async request => {
  await session(cookieRequest(request));
  let repair:string[]|undefined;
  if(request.method==='POST'){
    sameOrigin(request);
    const data=await body(request,2048) as {symbols?:unknown}|null;
    if(!Array.isArray(data?.symbols) || !data.symbols.length || data.symbols.length>marketPageSize ||
      !data.symbols.every(validSymbol) || new Set(data.symbols).size!==data.symbols.length)
      throw new HttpError(400,'补取的行情代码无效。');
    repair=data.symbols;
  } else if(request.method!=='GET') throw new HttpError(405,'不支持此操作。');
  const offset=Number(new URL(request.url).searchParams.get('offset')??0);
  if(!Number.isSafeInteger(offset) || offset<0 || offset%marketPageSize) throw new HttpError(400,'行情分页无效。');
  if(repair && offset)throw new HttpError(400,'请按代码补取行情。');
  const source=await brokerMarket(offset,repair);
  const ledger=source.broker?[]:(await store('state_get'))?.state?.ledger??[];
  return marketPage(source,offset,ledger,repair);
});
