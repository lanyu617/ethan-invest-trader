import { remind, type Reminder } from './authorization-reminders';
import { authorizationClock, defaults, parseLimits, type Limits } from '../lib/account-risk';
import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { config, HttpError } from '../../server/config.mjs';
import { store } from '../../server/store.mjs';
import { brokerClient, BrokerError, type Credentials, type Snapshot, type Tokens } from './schwab-client';
import { currentSymbols, marketPageSize } from '../lib/market-pages';
import { requiredCloses } from '../lib/holding-sessions';
import { cachedDaily } from './daily-cache';
import { repairDaily } from './daily-repair';

type Vault = {
  limits?: Limits;
  reminded?: string[];
  archive?: {accounts: Pick<Snapshot['accounts'][number], 'id'|'history'>[]};
  auth?: { credentials: Credentials; tokens: Tokens };
  snapshot?: Snapshot;
  warning?: string;
};
export type SchwabView = {
  limits?: Limits;
  status: 'setup' | 'login' | 'connected';
  snapshot?: Snapshot;
  authorized?: number;
  warning?: string;
};
type Rpc = (op: string, token?: string | null, payload?: object) => Promise<unknown>;
type Mode = 'auto' | 'refresh' | 'scheduled' | 'disconnect';

export function cloudSchwab() {
  const { accountKey } = config();
  // The database also has account identifiers. Derive independent keys from a server-only secret.
  const key = createHmac('sha256', process.env.APP_SESSION_SECRET!).update('schwab-cloud-v1:' + accountKey).digest();
  const owner = createHmac('sha256', key).update('owner').digest('hex');
  const call: Rpc = (op, token = null, payload = {}) => store('schwab', { op, owner, token, payload });
  return { owner, ...schwabService(key, call, fetch, remind) };
}

export function schwabService(key: Buffer, rpc: Rpc, request = fetch, notify?:Reminder) {
  function decode(record: unknown): Vault {
    if (!record) throw new HttpError(503, '嘉信云端连接尚未初始化。');
    const { sealed } = record as { sealed: string | null };
    if (sealed === null) return {};
    try {
      const buffer = Buffer.from(sealed, 'base64');
      const d = createDecipheriv('aes-256-gcm', key, buffer.subarray(0, 12));
      d.setAuthTag(buffer.subarray(12, 28));
      return JSON.parse(Buffer.concat([d.update(buffer.subarray(28)), d.final()]).toString());
    } catch {
      throw new HttpError(409, '无法解密嘉信连接，请核对云端配置。');
    }
  }

  async function exclusive<T>(work: (record: unknown, save: (v: Vault) => Promise<void>) => Promise<T>) {
    const lease = randomUUID();
    const record = await rpc('lock', lease);
    if (!record) throw new HttpError(409, '嘉信正在同步或尚未配置，请稍后重试。');
    async function save(data: Vault) {
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', key, iv);
      const ciphertext = Buffer.concat([c.update(JSON.stringify(data)), c.final()]);
      const sealed = Buffer.concat([iv, c.getAuthTag(), ciphertext]).toString('base64');
      if (!await rpc('save', lease, { sealed, active: !!data.auth }))
        throw new HttpError(409, '连接已变更或同步超时，请刷新页面。');
    }
    try { return await work(record, save); }
    finally { await rpc('release', lease).catch(() => {}); }
  }

  const login = (credentials: Credentials, code: string) => exclusive(async (record, save) => {
    const tokens = await brokerClient(credentials, request).exchange({ code });
    const prior = decode(record);
    const accounts = (prior.snapshot ?? prior.archive)?.accounts.map(({ id, history }) => ({ id, history }));
    await save({ limits:prior.limits, auth: { credentials, tokens }, archive: accounts ? { accounts } : undefined });
  });

  function view(data: Vault): SchwabView {
    const stale = data.snapshot && Date.now() - data.snapshot.at > 12 * 60000;
    return {
      limits:data.limits??defaults,
      status: data.auth ? 'connected' : 'login', authorized: data.auth?.tokens.authorized,
      snapshot: data.snapshot, warning: data.warning || (stale ? '云端快照已超过 12 分钟未更新。' : undefined),
    };
  }
  async function setLimits(input:unknown,expected:unknown) {
    const limits=parseLimits(input), previous=parseLimits(expected);
    if(!limits || !previous) throw new HttpError(400,'请检查风控参数。');
    return exclusive(async(record,save)=>{
      const data=decode(record);
      if(!data.auth) throw new HttpError(409,'请先连接嘉信。');
      if(JSON.stringify(previous)!==JSON.stringify(data.limits??defaults))
        throw new HttpError(409,'风控参数已在其他设备更改，请重新同步后确认。');
      data.limits=limits;
      await save(data);
      return view(data);
    });
  }
  async function sync(mode: Mode): Promise<SchwabView> {
    if (mode === 'disconnect') {
      if (!await rpc('disconnect')) throw new HttpError(409, '断开失败，请重试。');
      return { status: 'login' };
    }
    // Browsers read the saved snapshot. Only scheduled work or an explicit refresh updates the account snapshot.
    if (mode === 'auto') return view(decode(await rpc('read')));
    return exclusive(async (record, save) => {
      const data = decode(record);
      const auth = data.auth;
      if (!auth || (data.snapshot && Date.now() - data.snapshot.at < 10000)) return view(data);
      const client = brokerClient(auth.credentials, request);
      const refresh = async () => {
        auth.tokens = await client.exchange({ previous: auth.tokens });
        await save(data); // Persist a rotated refresh token even if a subsequent GET fails.
      };
      try {
        const due = auth.tokens.expires <= Date.now() + 6 * 60000;
        if (due) await refresh();
        try { data.snapshot = await client.snapshot(auth.tokens.access, data.snapshot ?? data.archive); }
        catch (error) {
          if (due || !(error instanceof BrokerError && error.kind === 'expired')) throw error;
          await refresh();
          data.snapshot = await client.snapshot(auth.tokens.access, data.snapshot ?? data.archive);
        }
        delete data.archive;
        delete data.warning;
      } catch (error) {
        if (error instanceof HttpError) throw error;
        const kind = error instanceof BrokerError ? error.kind : 'network';
        if (kind === 'auth' || kind === 'expired') {
          delete data.auth;
          data.warning = '授权失效或权限不足，自动同步已暂停。请重新授权并核对所选账户。';
        } else {
          data.warning = kind === 'busy' ? '嘉信请求频率受限，云端会稍后重试。'
            : kind === 'data' ? '嘉信返回的数据不完整，未更新快照。' : '嘉信同步失败，云端会稍后重试。'+(error instanceof BrokerError && error.detail ? '（'+error.detail+'）' : '');
        }
      }
      await save(data);
      const stage=data.auth?authorizationClock(auth.tokens.authorized)?.stage:'due';
      if(mode==='scheduled' && stage && notify) {
        const sent=data.reminded??[];
        const next=await notify(stage,sent).catch(()=>sent);
        if(next.length>sent.length) {data.reminded=next; await save(data);}
      }
      return view(data);
    });
  }
  async function run(ticket: string) {
    const job = await rpc('claim', ticket) as { probe: boolean } | null;
    if (!job) return 401;
    if (job.probe) return 200;
    const result = await sync('scheduled');
    return result.status === 'connected' && !result.warning ? 200 : 503;
  }
  async function markets() {
    const {auth}=decode(await rpc('read'));
    if(!auth) throw new HttpError(409,'请重新授权嘉信');
    return brokerClient(auth.credentials,request).markets(auth.tokens.access);
  }
  function reader(auth:NonNullable<Vault['auth']>,timeline?:{required?:Map<string,string[]>}) {
    // A repaired ledger may span more than two years. Never feed that series
    // to AI, simulations or minute calculations with a fixed lookback.
    const scope=createHmac('sha256',key).update((timeline?'timeline:':'daily:')+auth.tokens.authorized).digest('hex');
    const client=brokerClient(auth.credentials,request),access=auth.tokens.access;
    return {
      client,
      daily:(symbol:string,force=false,years:2|5|10=2)=>
        cachedDaily(scope,symbol,years,async()=>{
          const bars=await client.daily(access,symbol,years);
          if(!force || years!==2 || !timeline?.required)return bars;
          const days=timeline.required.size ? timeline.required.get(symbol)??[] : undefined;
          return repairDaily(bars,days,(first,last)=>client.dailyRange(access,symbol,first,last));
        },force),
    };
  }
  async function feed(paperSymbols?:string[],offset?:number,requested?:string[],watch:string[]=[]) {
    const data = decode(await rpc('read'));
    const auth = data.auth;
    if(!auth || !data.snapshot) return {view:view(data),prices:{},daily:null,minutes:null};
    const account=data.snapshot.accounts.length===1?data.snapshot.accounts[0]:undefined;
    const required=offset===0 && requested?.length && account?.history && !account.mismatch
      ? requiredCloses(account.history.entries,Date.now()) : undefined;
    const {client,daily}=reader(auth,offset===undefined?undefined:{required});
    // Closed holdings need historical closes, never a recurring live subscription.
    const held=paperSymbols??data.snapshot.accounts.flatMap(a=>a.positions.map(p=>p.symbol));
    const symbols=currentSymbols([...held,...watch]);
    const batch=requested?symbols.filter(s=>requested.includes(s)):offset===undefined?symbols:symbols.slice(offset,offset+marketPageSize);
    const prices=await client.quotes(auth.tokens.access,batch,false).catch(()=>({}));
    const minutes=client.markets(auth.tokens.access).minutes;
    return { view: view(data), prices, daily, minutes };
  }
  async function stream(signal:AbortSignal) {
    const {auth,snapshot}=decode(await rpc('read'));
    if(!auth || !snapshot || auth.tokens.expires<=Date.now()) throw new HttpError(409,'请同步嘉信。');
    const held=snapshot.accounts.flatMap(a=>a.positions.map(p=>p.symbol));
    return brokerClient(auth.credentials,request).stream(auth.tokens.access,held,signal);
  }
  async function strategyBars() {
    const {auth}=decode(await rpc('read'));
    if(!auth) throw new HttpError(409,'请先连接嘉信账户。');
    const {daily}=reader(auth);
    return daily('TQQQ',false,10).catch(()=>daily('TQQQ'));
  }
  async function sessionPortfolio() {
    const {auth,snapshot}=decode(await rpc('read'));
    const account=snapshot?.accounts.length===1?snapshot.accounts[0]:null;
    if(!auth || !snapshot || !account?.history || account.mismatch)throw new HttpError(409,'请先同步并核对嘉信账户。');
    const {client,daily}=reader(auth);
    return {account:account.id,at:snapshot.at,entries:account.history.entries,daily,
      minutes:client.markets(auth.tokens.access).holdingMinutes};
  }
  return { strategyBars, stream, login, sync, run, setLimits, feed, markets, sessionPortfolio, ready: () => rpc('ready') };
}
