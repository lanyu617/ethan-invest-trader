'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { decodeState, freshState, type AppState } from '../core';
import type { Market } from '../portfolio';
import { retireLegacyPlan } from './use-day-plan';
import { api, ApiError } from '../lib/client-api';
import { historyDue, loadMarketPages, marketPageSize, marketRequirements, observedMarket, mergeHistory, repairSymbols, missingSession, type MarketPage, type SavedMarket } from '../lib/market-pages';
import type { SchwabView } from '../server/schwab';

export interface Session { username: string; expiresAt: number }
interface Saved { brokerOnly?: boolean; state: AppState | null; version: number }
export const LEGACY_KEY = 'ethan-invest-trader.local.v1';

export function useWorkspace() {
  const [user, setUser] = useState<Session | null>(null);
  const [state, setState] = useState<AppState>(freshState);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedMarket, setMarketData] = useState<SavedMarket | null>(null);
  const marketData=savedMarket?.market??null;
  const [marketError, setMarketError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [repairInfo,setRepairInfo]=useState<{remaining:{symbol:string;reason:string}[];due:number;recovered:number;attempts:number}>();
  const [brokerOnly, setBrokerOnly] = useState(false);
  const [legacyAvailable, setLegacyAvailable] = useState(false);
  const snapshot = useRef({ state, version: 0, user });
  const generation = useRef(0);
  const busy = useRef(false);
  const marketRef = useRef<SavedMarket | null>(null);
  const pendingMarket=useRef<number|null>(null);
  const activeAccount=useRef<ReturnType<typeof observedMarket>|null>(null);
  const reload=useRef(false);
  const retries=useRef({symbols:[] as string[],attempts:0,due:Infinity});
  const lastHistory=useRef(0);
  const lastRepair=useRef(0);
  const channel = useRef<BroadcastChannel | null>(null);

  const lock = useCallback((text = '') => {
    generation.current++;
    activeAccount.current=null;reload.current=false;setRepairInfo(undefined);
    lastRepair.current=0;
    retries.current={symbols:[],attempts:0,due:Infinity};
    const empty = freshState(); snapshot.current = { state: empty, version: 0, user: null };
    marketRef.current = null; setMarketData(null); setMarketError(''); setState(empty); setUser(null); setMessage(text); setLoading(false); setLegacyAvailable(false);
  }, []);
  const fetchHistory = useCallback(async function read(repair?:string[]) {
    const current = generation.current;
    if(pendingMarket.current===current) {
      if(!repair)reload.current=true;
      return;
    }
    pendingMarket.current=current;
    if(!repair)lastHistory.current=Date.now();
    else lastRepair.current=Date.now();
    let initialRepair:string[]|undefined;
    setRefreshing(true);
    function schedule(symbols:string[],failed=false,required?:Map<string,string[]>){
      const attempts=failed||repair?retries.current.attempts+1:0;
      const delay=Math.min(15,2**Math.min(attempts,4));
      const due=failed||symbols.length?Date.now()+delay*60000:Infinity;
      const market=marketRef.current?.market;
      const remaining=symbols.map(symbol=>({symbol,reason:missingSession(symbol==='TQQQ'?market:market?.assets?.[symbol],Date.now(),required?.get(symbol))}));
      const recovered=failed?0:retries.current.symbols.filter(s=>!symbols.includes(s)).length;
      setRepairInfo(previous=>failed||symbols.length||recovered?{
        remaining,due,attempts,recovered:recovered+(previous?.remaining.length?previous.recovered:0),
      }:undefined);
      retries.current={symbols,attempts,due};
    }
    try {
      const result=await loadMarketPages(offset=>repair?api<MarketPage>('market','POST',{symbols:repair}):
        api<MarketPage>(offset?'market?offset='+offset:'market'),
        ()=>current===generation.current && !!snapshot.current.user);
      if(!result || current!==generation.current || !snapshot.current.user) return;
      if(activeAccount.current && result.scope!==activeAccount.current.scope){
        schedule([],true);
        setMarketError('等待账户与行情同步。');
        return;
      }
      if(repair && (!result.scope || result.scope!==marketRef.current?.scope)){
        reload.current=true;
        return;
      }
      const market=mergeHistory(marketRef.current,result,repair);
      const remain=repair?retries.current.symbols.filter(s=>!repair.includes(s)):[];
      const now=Date.now(),account=activeAccount.current;
      const required=marketRequirements(account?.entries,now);
      const gaps=result.scope?repairSymbols(market,[...remain,...result.gaps],now,required,account?.active):result.gaps;
      marketRef.current={market,scope:result.scope};
      setMarketData(marketRef.current);
      schedule(gaps,false,required);
      // Try one bounded repair immediately, then use the normal backoff.
      if(!repair && account?.scope && gaps.length && now-lastRepair.current>60000)
        initialRepair=gaps.slice(0,marketPageSize);
      setMarketError(gaps.length?'部分证券的报价或日线缺失，正在按标的自动补取。':'');
    } catch (error) {
      if (current !== generation.current) return;
      if (error instanceof ApiError && error.status === 401) lock(error.message);
      else {
        if(repair && error instanceof ApiError && error.status===409)reload.current=true;
        const pending=retries.current.symbols;
        schedule(repair?[...pending.filter(s=>!repair.includes(s)),...repair]:pending,true);
        setMarketError('历史行情暂不可用，稍后自动重试。');
      }
    } finally {
      if(pendingMarket.current===current) {
        pendingMarket.current=null; setRefreshing(false);
        if(reload.current && generation.current===current){
          reload.current=false;void read();
        }else if(initialRepair && generation.current===current)void read(initialRepair);
      }
    }
  }, [lock]);
  const refreshMarket=useCallback(()=>fetchHistory(),[fetchHistory]);
  const retryMissing=useCallback(()=>{
    const targets=retries.current.symbols.slice(0,marketPageSize);
    return fetchHistory(targets.length?targets:undefined);
  },[fetchHistory]);
  const observeAccount=useCallback((view:SchwabView)=>{
    const account=observedMarket(view);
    const {scope}=account;
    const prior=activeAccount.current;
    activeAccount.current=account;
    const changed=prior ? scope!==prior.scope : !!marketRef.current && marketRef.current.scope!==scope;
    if(changed){
      marketRef.current=null;setMarketData(null);setMarketError('');setRepairInfo(undefined);
      lastRepair.current=0;
      retries.current={symbols:[],attempts:0,due:Infinity};
    }
    if(scope && (changed || (prior && account.key!==prior.key)))void fetchHistory();
    else if(scope && !prior && marketRef.current?.scope===scope && account.entries?.length){
      // The market response may have arrived before the account snapshot.
      const now=Date.now(),required=marketRequirements(account.entries,now);
      const gaps=repairSymbols(marketRef.current.market,retries.current.symbols,now,required,account.active);
      if(gaps.length)void fetchHistory(gaps.slice(0,marketPageSize));
      else if(retries.current.symbols.length){
        // The ledger can rule out gaps outside the actual holding period.
        retries.current={symbols:[],attempts:0,due:Infinity};
        setMarketError('');setRepairInfo(undefined);
      }
    }
  },[fetchHistory]);
  const load = useCallback(async () => {
    const current = ++generation.current;
    try {
      const session = await api<Session>('auth'); const saved = await api<Saved>('state');
      if (current !== generation.current) return;
      const next = saved.state ? decodeState(JSON.stringify(saved.state)) : freshState();
      snapshot.current = { state: next, version: saved.version, user: session };
      setState(next); setUser(session); setMessage('');
      setBrokerOnly(!!saved.brokerOnly);
      if (saved.brokerOnly) {
        try {
          localStorage.removeItem(LEGACY_KEY);
          retireLegacyPlan(session.username);
        } catch { /* Browser storage is unavailable. */ }
        setLegacyAvailable(false);
      } else {
        try { setLegacyAvailable(!!localStorage.getItem(LEGACY_KEY)); } catch { setLegacyAvailable(false); }
      }
      void refreshMarket();
    } catch (error) {
      if (current === generation.current) lock(error instanceof ApiError ? (error.message === '请登录。' ? '' : error.message) : '无法连接服务，请联网后重试。');
    } finally { if (current === generation.current) setLoading(false); }
  }, [lock, refreshMarket]);
  useEffect(() => { void load(); return () => { generation.current++; }; }, [load]);
  useEffect(()=>{
    if(!user || !brokerOnly) return;
    const check=()=>{
      if(document.hidden || !navigator.onLine || pendingMarket.current!==null)return;
      const now=Date.now(),{symbols,due}=retries.current;
      if(historyDue(marketRef.current?.market??null,lastHistory.current,now,!!symbols.length))void fetchHistory();
      else if(now>=due)void fetchHistory(symbols.length?symbols.slice(0,marketPageSize):undefined);
    };
    const timer=setInterval(check,60000);
    window.addEventListener('online',check);
    document.addEventListener('visibilitychange',check);
    return ()=>{
      clearInterval(timer);
      window.removeEventListener('online',check);
      document.removeEventListener('visibilitychange',check);
    };
  },[user,brokerOnly,fetchHistory]);
  useEffect(() => {
    const authChannel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('ethan-auth'); channel.current = authChannel;
    if (authChannel) authChannel.onmessage = event => { if (event.data === 'logout') lock('已退出登录。'); };
    const check = () => {
      const session = snapshot.current.user; if (!session) return;
      if (session.expiresAt <= Date.now()) { lock('登录已过期，请重新登录。'); return; }
      const current = generation.current;
      void api('auth').catch(error => { if (current === generation.current && error instanceof ApiError && error.status === 401) lock(error.message); });
    };
    const focus = () => { if (document.visibilityState === 'visible') check(); };
    const restore = (event: PageTransitionEvent) => { if (event.persisted) { lock(); setLoading(true); void load(); } };
    const timer = setInterval(check, 60000);
    document.addEventListener('visibilitychange', focus); window.addEventListener('pageshow', restore);
    return () => { clearInterval(timer); authChannel?.close(); channel.current = null; document.removeEventListener('visibilitychange', focus); window.removeEventListener('pageshow', restore); };
  }, [load, lock]);

  const login = async (username: string, password: string) => { await api('auth', 'POST', { username, password }); await load(); };
  const logout = async () => { await api('auth', 'DELETE'); lock('已退出登录。'); channel.current?.postMessage('logout'); };
  const save = async (update: AppState | ((draft: AppState) => void)) => {
    if (busy.current) throw new Error('正在保存，请稍候。');
    if (!snapshot.current.user) throw new Error('请重新登录。');
    busy.current = true; setSaving(true); const current = generation.current;
    try {
      const next = typeof update === 'function' ? structuredClone(snapshot.current.state) : structuredClone(update);
      if (typeof update === 'function') update(next);
      if (!brokerOnly && marketRef.current) { const q=marketRef.current.market; const refreshed=new Set(['TQQQ',...Object.keys(q.assets??{})]); next.ledgerSplits=[...(next.ledgerSplits??[]).filter(s=>!refreshed.has(s.symbol??'TQQQ')),...q.splits,...Object.entries(q.assets??{}).flatMap(([symbol,m])=>m.splits.map(s=>({...s,symbol})))]; }
      const valid = decodeState(JSON.stringify(next));
      const saved = await api<Saved>('state', 'PUT', { state: valid, version: snapshot.current.version });
      if (current !== generation.current) throw new Error('会话已改变，请重新登录。');
      const result = decodeState(JSON.stringify(saved.state)); snapshot.current = { ...snapshot.current, state: result, version: saved.version }; setState(result);
    } catch (error) { if (current === generation.current && error instanceof ApiError && error.status === 401) lock(error.message); throw error; }
    finally { busy.current = false; setSaving(false); }
  };
  const market = useMemo(() => {
    if(!marketData&&!state.valuationMarks?.length&&!state.ledgerSplits?.length)return null;
    const empty=():Market=>({price:0,at:'',source:'',marks:[],splits:[]});
    const root:Market={...(marketData??empty()),assets:{...marketData?.assets}};
    const symbols=new Set(['TQQQ',...Object.keys(root.assets??{}),...(state.valuationMarks??[]).map(m=>m.symbol??'TQQQ'),...(state.ledgerSplits??[]).map(s=>s.symbol??'TQQQ')]);
    for(const symbol of symbols){
      let q=symbol==='TQQQ'?root:root.assets![symbol]??empty();
      const manual=(state.valuationMarks??[]).filter(m=>(m.symbol??'TQQQ')===symbol).sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
      const latest=manual.at(-1);const stored=(state.ledgerSplits??[]).filter(s=>(s.symbol??'TQQQ')===symbol);
      q={...q,marks:[...q.marks,...manual],splits:q.splits.length?q.splits:stored};
      if(latest&&(!q.at||Date.parse(latest.at)>Date.parse(q.at)))q={...q,price:latest.price,at:latest.at,source:'Manual quote'};
      if(symbol==='TQQQ')Object.assign(root,q);else root.assets![symbol]=q;
    }
    return root;
  }, [state.valuationMarks, state.ledgerSplits, marketData]);
  return { user, state, brokerOnly, loading, message, saving, market, automaticMarket:marketData, automaticMarketScope:savedMarket?.scope, marketError, refreshing, repairInfo,retryMissing,legacyAvailable, login, logout, load, save, refreshMarket, observeAccount };
}
export type WorkspaceModel = ReturnType<typeof useWorkspace>;
