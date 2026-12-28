import { useBrokerStream } from './use-broker-stream';
import { marketScope } from '../lib/market-pages';
import type { Limits } from '../lib/account-risk';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { SchwabView } from '../server/schwab';

// All refreshes that arrive during one request await a *new* snapshot, not
// the old in-flight read. Coalesce a burst into just one follow-up request.
export function pendingRefresh() {
  let waiting:{result:Promise<boolean|undefined>;finish:(value:boolean|undefined)=>void}|undefined;
  return {
    request() {
      if(!waiting) {
        let finish!:(value:boolean|undefined)=>void;
        const result=new Promise<boolean|undefined>(resolve=>{finish=resolve;});
        waiting={result,finish};
      }
      return waiting.result;
    },
    drain(run?:()=>Promise<boolean|undefined>) {
      const task=waiting;
      waiting=undefined;
      if(task){
        if(run)void run().then(task.finish,()=>task.finish(undefined));
        else task.finish(undefined);
      }
    }
  };
}

export function useSchwab() {
  const [view, setView] = useState<SchwabView>();
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const queued = useRef(pendingRefresh());
  const sync = useCallback(async function read(mode: 'auto' | 'refresh' | 'disconnect' | 'limits', limits?:Limits,previous?:Limits):Promise<boolean|undefined> {
    if (pending.current) return mode==='refresh'?queued.current.request():undefined;
    const controller = new AbortController();
    let disconnected=mode==='disconnect';
    pending.current = controller;
    setBusy(true);
    try {
      const response = await fetch('/api/schwab', {
        method: 'POST', cache: 'no-store', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode, limits, previous }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(115000)]),
      });
      const result = await response.json();
      if (controller.signal.aborted) return;
      if (response.ok) { setView(result); return true; }
      else if (response.status === 401 || response.status === 403) {disconnected=true;setView(undefined);}
      else setView(previous => ({ status: 'login', ...previous, warning: result.error || '嘉信同步失败。' }));
    } catch {
      if (!controller.signal.aborted) setView(previous => ({ status: 'setup', ...previous, warning: '无法连接云端服务，请稍后重试。' }));
    } finally {
      if (pending.current === controller) {
        pending.current = null; setBusy(false);
        queued.current.drain(disconnected?undefined:()=>read('refresh'));
      }
    }
  }, []);

  useEffect(() => {
    const update = () => { if (!document.hidden && navigator.onLine) void sync('auto'); };
    update();
    const timer = setInterval(update, 300000);
    document.addEventListener('visibilitychange', update);
    window.addEventListener('online', update);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
      window.removeEventListener('online', update);
      pending.current?.abort();
      queued.current.drain();
      pending.current = null;
    };
  }, [sync]);
  const accounts=view?.snapshot?.accounts??[];
  const owner=view && marketScope(view);
  const symbols=[...new Set(accounts.flatMap(a=>a.positions.map(p=>p.symbol)))].sort().join(',');
  const stream=useBrokerStream(view?.status==='connected' && !!owner,sync,owner,symbols);
  return { view, busy, sync, stream, marketScope:owner };
}
