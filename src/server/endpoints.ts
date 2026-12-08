import { login, logout, session } from '../../server/auth.mjs';
import { store } from '../../server/store.mjs';
import { market } from '../../server/market.mjs';
import { HttpError } from '../../server/config.mjs';
import { decodeState } from '../core';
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
export const stateEndpoint = endpoint(async (request, headers) => {
  await session(cookieRequest(request));
  if (request.method === 'GET') return store('state_get');
  if (request.method === 'PUT') {
    sameOrigin(request);
    const data = await body(request) as { version?: unknown; state?: unknown } | null;
    if (!data || typeof data.version !== 'number' || !Number.isSafeInteger(data.version) || data.version < 0) throw new HttpError(400, '记录版本无效。');
    let state; try { state = decodeState(JSON.stringify(data.state)); } catch { throw new HttpError(400, '记录格式无效。'); }
    const result = await store('state_save', { expected_version: data.version, new_state: state });
    if (!result) throw new HttpError(409, '其他窗口已更新记录，请重新载入后再操作。');
    return result;
  }
  headers.set('Allow', 'GET, PUT'); throw new HttpError(405, '不支持此操作。');
});
export const marketEndpoint = endpoint(async (request) => {
  await session(cookieRequest(request));
  if (request.method !== 'GET') throw new HttpError(405, '不支持此操作。');
  const saved=await store('state_get');
  const symbols=[...new Set<string>((saved?.state?.ledger??[]).filter((e:Entry)=>!isCash(e.kind)).map((e:Entry)=>symbolOf(e)))].filter(s=>s!=='TQQQ'&&validSymbol(s));
  if(symbols.length>20)throw new HttpError(400,'最多支持 20 只证券的行情。');
  const results=await Promise.allSettled(['TQQQ',...symbols].map(symbol=>market({symbol})));
  const root=results[0].status==='fulfilled'?results[0].value:{price:0,at:'',source:'TQQQ 行情暂不可用',marks:[],splits:[]};
  const assets:Record<string,Awaited<ReturnType<typeof market>>>={};
  results.slice(1).forEach((result,i)=>{if(result.status==='fulfilled')assets[symbols[i]]=result.value;});
  if(results.every(r=>r.status==='rejected'))throw new HttpError(503,'行情暂不可用，可手动估值。');
  // OHLCV is for server-side research; don't send years of extra bars to phones.
  const compact=(q:Awaited<ReturnType<typeof market>>)=>{const {bars,...rest}=q;void bars;return rest;};
  return {...compact(root),assets:Object.fromEntries(Object.entries(assets).map(([s,q])=>[s,compact(q)]))};
});
