import { useBrokerStream } from './use-broker-stream';
import type { Limits } from '../lib/account-risk';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { SchwabView } from '../server/schwab';

export function useSchwab() {
  const [view, setView] = useState<SchwabView>();
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const sync = useCallback(async (mode: 'auto' | 'refresh' | 'disconnect' | 'limits', limits?:Limits,previous?:Limits) => {
    if (pending.current) return;
    const controller = new AbortController();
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
      else if (response.status === 401 || response.status === 403) setView(undefined);
      else setView(previous => ({ status: 'login', ...previous, warning: result.error || '嘉信同步失败。' }));
    } catch {
      if (!controller.signal.aborted) setView(previous => ({ status: 'setup', ...previous, warning: '无法连接云端服务，请稍后重试。' }));
    } finally {
      if (pending.current === controller) { pending.current = null; setBusy(false); }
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
      pending.current = null;
    };
  }, [sync]);
  const stream=useBrokerStream(view?.status==='connected' && !!view.snapshot,sync);
  return { view, busy, sync, stream };
}
