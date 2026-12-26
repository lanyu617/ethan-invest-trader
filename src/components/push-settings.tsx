'use client';
import { useEffect, useState } from 'react';
import { AI_REVIEW_MINUTES, ALERT_MINUTES } from '../ai/market-alert';
import { tradingSession } from '../ai/market-session';
import { api } from '../lib/client-api';
import { localBeijing } from '../lib/format';
import css from './push-settings.module.css';

type Device = { manager: PushManager; publicKey: string; enabled: boolean };
const denied = '通知已被阻止，请在系统或浏览器设置中允许通知。';
const keyBytes=(key:string)=>Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')),c=>c.charCodeAt(0));
function matchesKey(sub:PushSubscription,key:string) {
  const value=sub.options?.applicationServerKey;
  if(!value) return true;
  const expected=keyBytes(key);
  return value.byteLength===expected.length && new Uint8Array(value).every((n,i)=>n===expected[i]);
}

function deviceGuide() {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone;
  if (ios && !standalone) return '请在 Safari 中点「分享」→「添加到主屏幕」，从主屏幕打开后开启提醒。';
  if (!window.isSecureContext || !('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return '当前浏览器不支持推送。';
  }
  return '';
}

function useSchedule() {
  const [now, setNow] = useState(Date.now);
  const session = tradingSession(now);
  const start = Date.parse(session.start);
  const end = Date.parse(session.end);
  useEffect(() => {
    const timer = setTimeout(() => setNow(Date.now()), Math.max(1, end - Date.now()));
    return () => clearTimeout(timer);
  }, [end]);
  const time = (at: number) => localBeijing(new Date(at)).slice(11,16);
  const afterOpen = (offset: number) => time(start + offset * 60000);
  return { session, afterOpen, close: time(end) };
}

function ScheduledAnalysis({ at }: { at: string }) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let active = true;
    api<{ enabled: boolean }>('market-alerts/ai')
      .then(result => { if (active) setEnabled(result.enabled); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [reload]);

  async function toggle() {
    if (enabled === null || saving) return;
    setSaving(true);
    setFailed(false);
    try {
      const result = await api<{ enabled: boolean }>('market-alerts/ai', 'POST', { enabled: !enabled });
      setEnabled(result.enabled);
      window.dispatchEvent(new CustomEvent('ethan-review-schedule',{detail:result.enabled}));
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  return <section className={'card ' + css.card} aria-label="定时 AI 分析">
    <div className="between">
      <h2>定时 AI 分析</h2>
      {enabled !== null ? <button type="button" className={css.toggle} role="switch" aria-label="定时 AI 分析"
        aria-describedby="scheduled-ai-cost" aria-checked={enabled} disabled={saving} onClick={toggle}>
        {saving ? '更新中' : enabled ? '账户已开启' : '账户已关闭'}<span/>
      </button> : failed
        ? <button className="text-button" onClick={() => { setFailed(false); setReload(n => n + 1); }}>重新读取</button>
        : <small>读取中…</small>}
    </div>
    <div className={css.reviewTime}>
      <span>交易日开盘后 {AI_REVIEW_MINUTES / 60} 小时</span>
      <strong>北京时间 {at}</strong>
    </div>
    <p id="scheduled-ai-cost">结合新闻复核交易计划，计入 AI 额度。</p>
    {failed && <p className={css.message} role="status">{enabled === null ? '暂时无法读取定时分析设置。' : '未能保存定时分析设置，请重试。'}</p>}
  </section>;
}

function DevicePush({ session, afterOpen, close }: ReturnType<typeof useSchedule>) {
  const [first, recurring] = ALERT_MINUTES;
  const [device, setDevice] = useState<Device | null>(null);
  const [message, setMessage] = useState('');
  const [retry, setRetry] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let active = true;
    async function inspect() {
      const guide = deviceGuide();
      if (guide) return setMessage(guide);
      const { publicKey, configured } = await api<{ publicKey: string; configured: boolean }>('push');
      const registration = await navigator.serviceWorker.getRegistration('/');
      if (!active) return;
      if (!registration?.active || registration.waiting) return setMessage('请先更新应用或刷新页面。');
      const manager = registration.pushManager;
      const local = await manager.getSubscription();
      const enabled = !!local && matchesKey(local,publicKey) && (await api<{ subscribed: boolean }>('push', 'POST', { check: local.endpoint })).subscribed;
      if (!active) return;
      if (!enabled && (!configured || !publicKey)) return setMessage('推送服务暂未开启。');
      if (!enabled && Notification.permission === 'denied') return setMessage(denied);
      setDevice({ manager, publicKey, enabled });
    }
    inspect().catch(() => {
      if (active) { setMessage('暂时无法读取推送状态。'); setRetry(true); }
    });
    return () => { active = false; };
  }, [reload]);

  async function toggle() {
    if (!device || busy) return;
    setBusy(true);
    setMessage('');
    try {
      const { manager, publicKey, enabled } = device;
      if (enabled) {
        const current = await manager.getSubscription();
        if (current) {
          await api('push', 'DELETE', { endpoint: current.endpoint });
          await current.unsubscribe();
        }
      } else {
        // Ask directly in the click handler, before any network or registration work.
        const permission = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
        if (permission !== 'granted') {
          if (permission === 'denied') { setDevice(null); setMessage(denied); }
          else setMessage('未获得通知权限。');
          return;
        }
        const key = keyBytes(publicKey);
        let current = await manager.getSubscription();
        if(current && !matchesKey(current,publicKey)) {
          await api('push','DELETE',{endpoint:current.endpoint});
          await current.unsubscribe();
          current=null;
        }
        const subscription = current ?? await manager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
        try {
          await api('push', 'POST', { subscription: subscription.toJSON() });
        } catch (error) {
          if (!current) await subscription.unsubscribe();
          throw error;
        }
      }
      setDevice({ ...device, enabled: !enabled });
    } catch {
      setMessage(device.enabled ? '未能关闭推送，请重试。' : '未能开启推送，请重试。');
    } finally {
      setBusy(false);
    }
  }

  return <section className={'card ' + css.card} aria-label="开盘提醒">
    <div className="between">
      <h2>开盘提醒</h2>
      {device && <button type="button" className={css.toggle} role="switch" aria-label="本设备推送"
        aria-checked={device.enabled} disabled={busy} onClick={toggle}>
        {busy ? '更新中' : device.enabled ? '本机已开启' : '本机已关闭'}<span/>
      </button>}
    </div>
    <small>{session.day.slice(5).replace('-', '/')} · 北京时间</small>
    <dl className={css.schedule}>
      <dt>开盘后约 {first} 分钟</dt><dd>{afterOpen(first)}</dd>
      <dt>每半小时</dt><dd>{afterOpen(recurring)} – 次日 {afterOpen(ALERT_MINUTES[ALERT_MINUTES.length - 1])}</dd>
      <dt>{session.early ? '提前收盘' : '收盘'}</dt><dd>次日 {close}</dd>
    </dl>
    <p>推送 TQQQ 涨跌和待挂提醒。金额隐私会隐藏交易信息。本设备开启推送后，也会在嘉信授权预计到期前 24 小时和 6 小时收到提醒。</p>
    {(message || !device) && <p role="status" className={css.message}>{message || '正在检查本机推送状态…'}
      {retry && <button className="text-button" onClick={() => { setRetry(false); setMessage(''); setReload(n => n + 1); }}>重试</button>}
    </p>}
  </section>;
}

export function PushSettings() {
  const schedule = useSchedule();
  return <>
    <DevicePush {...schedule}/>
    <ScheduledAnalysis at={schedule.afterOpen(AI_REVIEW_MINUTES)}/>
  </>;
}
