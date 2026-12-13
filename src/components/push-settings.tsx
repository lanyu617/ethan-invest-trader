'use client';
import { useEffect, useState } from 'react';
import { ALERT_MINUTES } from '../ai/market-alert';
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

function Schedule() {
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
  const [first, recurring] = ALERT_MINUTES;
  return <>
    <small>{session.day.slice(5).replace('-', '/')} · 北京时间</small>
    <dl className={css.schedule}>
      <dt>开盘后约 {first} 分钟</dt><dd>{afterOpen(first)}</dd>
      <dt>每半小时</dt><dd>{afterOpen(recurring)} – 次日 {afterOpen(ALERT_MINUTES[ALERT_MINUTES.length - 1])}</dd>
      <dt>{session.early ? '提前收盘' : '收盘'}</dt><dd>次日 {time(end)}</dd>
    </dl>
  </>;
}

export function PushSettings() {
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
    <Schedule/>
    <p>推送 TQQQ 涨跌和待挂提醒。开启金额隐私后只推行情。</p>
    {(message || !device) && <p role="status" className={css.message}>{message || '正在检查本机推送状态…'}
      {retry && <button className="text-button" onClick={() => { setRetry(false); setMessage(''); setReload(n => n + 1); }}>重试</button>}
    </p>}
  </section>;
}
