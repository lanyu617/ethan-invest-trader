'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { decodeState, freshState, type AppState } from '../core';
import type { Market } from '../portfolio';
import { retireLegacyPlan } from './use-day-plan';
import { api, ApiError } from '../lib/client-api';
import { historyDue, loadMarketPages, type MarketPage } from '../lib/market-pages';

export interface Session { username: string; expiresAt: number }
interface Saved { brokerOnly?: boolean; state: AppState | null; version: number }
export const LEGACY_KEY = 'ethan-invest-trader.local.v1';

export function useWorkspace() {
  const [user, setUser] = useState<Session | null>(null);
  const [state, setState] = useState<AppState>(freshState);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const [marketData, setMarketData] = useState<Market | null>(null);
  const [marketError, setMarketError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [brokerOnly, setBrokerOnly] = useState(false);
  const [legacyAvailable, setLegacyAvailable] = useState(false);
  const snapshot = useRef({ state, version: 0, user });
  const generation = useRef(0);
  const busy = useRef(false);
  const marketRef = useRef<Market | null>(null);
  const pendingMarket=useRef<number|null>(null);
  const lastHistory=useRef(0);
  const channel = useRef<BroadcastChannel | null>(null);

  const lock = useCallback((text = '') => {
    generation.current++;
    const empty = freshState(); snapshot.current = { state: empty, version: 0, user: null };
    marketRef.current = null; setMarketData(null); setMarketError(''); setState(empty); setUser(null); setMessage(text); setLoading(false); setLegacyAvailable(false);
  }, []);
  const refreshMarket = useCallback(async () => {
    const current = generation.current;
    if(pendingMarket.current===current) return;
    pendingMarket.current=current;
    lastHistory.current=Date.now();
    setRefreshing(true);
    try {
      const result=await loadMarketPages(offset=>api<MarketPage>(offset?'market?offset='+offset:'market'),
        ()=>current===generation.current && !!snapshot.current.user);
      if(!result || current!==generation.current || !snapshot.current.user) return;
      marketRef.current=result.market;
      setMarketData(result.market);
      setMarketError(result.missing?'部分证券的报价或日线缺失，收益记录可能不完整。':'');
    } catch (error) {
      if (current !== generation.current) return;
      if (error instanceof ApiError && error.status === 401) lock(error.message);
      else setMarketError('历史行情暂不可用，请稍后刷新。');
    } finally {
      if(pendingMarket.current===current) { pendingMarket.current=null; setRefreshing(false); }
    }
  }, [lock]);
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
      if(!document.hidden && navigator.onLine && historyDue(marketRef.current,lastHistory.current,Date.now())) void refreshMarket();
    };
    const timer=setInterval(check,60000);
    window.addEventListener('online',check);
    document.addEventListener('visibilitychange',check);
    return ()=>{
      clearInterval(timer);
      window.removeEventListener('online',check);
      document.removeEventListener('visibilitychange',check);
    };
  },[user,brokerOnly,refreshMarket]);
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
      if (!brokerOnly && marketRef.current) { const q=marketRef.current; const refreshed=new Set(['TQQQ',...Object.keys(q.assets??{})]); next.ledgerSplits=[...(next.ledgerSplits??[]).filter(s=>!refreshed.has(s.symbol??'TQQQ')),...q.splits,...Object.entries(q.assets??{}).flatMap(([symbol,m])=>m.splits.map(s=>({...s,symbol})))]; }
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
  return { user, state, brokerOnly, loading, message, saving, market, automaticMarket:marketData, marketError, refreshing, legacyAvailable, login, logout, load, save, refreshMarket };
}
export type WorkspaceModel = ReturnType<typeof useWorkspace>;
