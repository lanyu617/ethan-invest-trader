'use client';
import { useEffect, useState } from 'react';
interface InstallEvent extends Event { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> }
export function usePwa() {
  const [online, setOnline] = useState(true);
  const [waiting, setWaiting] = useState<ServiceWorker | null>(null);
  const [installEvent, setInstallEvent] = useState<InstallEvent | null>(null);
  useEffect(() => {
    let active = true; let reloading = false; let registration: ServiceWorkerRegistration | undefined;
    let installing: ServiceWorker | null = null;
    const network = () => setOnline(navigator.onLine);
    const beforeInstall = (event: Event) => { event.preventDefault(); setInstallEvent(event as InstallEvent); };
    const installed = () => setInstallEvent(null);
    const controller = () => { if (navigator.serviceWorker.controller && !reloading) { reloading = true; window.location.reload(); } };
    const check = () => { if (active && registration?.waiting) setWaiting(registration.waiting); };
    const found = () => { installing = registration?.installing ?? null; installing?.addEventListener('statechange', check); };
    network(); window.addEventListener('online', network); window.addEventListener('offline', network); window.addEventListener('beforeinstallprompt', beforeInstall); window.addEventListener('appinstalled', installed);
    if ('serviceWorker' in navigator && window.isSecureContext) {
      navigator.serviceWorker.addEventListener('controllerchange', controller);
      void navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }).then(reg => { if (!active) return; registration = reg; check(); reg.addEventListener('updatefound', found); }).catch(() => {});
    }
    return () => { active = false; window.removeEventListener('online', network); window.removeEventListener('offline', network); window.removeEventListener('beforeinstallprompt', beforeInstall); window.removeEventListener('appinstalled', installed); navigator.serviceWorker?.removeEventListener('controllerchange', controller); registration?.removeEventListener('updatefound', found); installing?.removeEventListener('statechange', check); };
  }, []);
  return { online, waiting, update: () => waiting?.postMessage({ type: 'ACTIVATE_UPDATE' }), install: async () => { if (!installEvent) return false; await installEvent.prompt(); await installEvent.userChoice; setInstallEvent(null); return true; } };
}
