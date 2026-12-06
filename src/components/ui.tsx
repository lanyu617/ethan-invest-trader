import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';
export function Button({ children, kind = 'primary', action, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: string; action?: string }) {
  return <button type="button" className={`button ${kind}`} data-action={action} {...props}>{children}</button>;
}
export function Field({ label, hint, type = 'number', ...props }: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string }) {
  return <label className="field"><span>{label}</span><input type={type} {...(type === 'number' ? { min: 0, max: 1e9, step: 'any', inputMode: 'decimal' as const } : {})} {...(type === 'datetime-local' ? { step: 1 } : {})} {...props}/>{hint && <small>{hint}</small>}</label>;
}
export function Intro({ english, children }: { english: string; children: ReactNode }) { return <header className="page-intro"><div className="eyebrow">{english}</div><h1>{children}</h1><p>TQQQ · 美元 · 北京时间</p></header>; }
export function Metric({ label, value, note }: { label: string; value: string; note?: string }) { return <div className="metric-mini"><small>{label}</small><strong className="num">{value}</strong>{note && <small>{note}</small>}</div>; }
export function InfoRow({ label, children }: { label: string; children: ReactNode }) { return <div className="info-row"><span>{label}</span><span>{children}</span></div>; }
export function Icon({ name, size = 20 }: { name: string; size?: number }) {
  const paths: Record<string, ReactNode> = {
    spark: <><path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5Z"/><path d="M20 2v4M18 4h4"/></>,
    compass: <><circle cx="12" cy="12" r="9"/><path d="m16 8-3 5-5 3 3-5z"/></>,
    wallet: <path d="M20 8V6a2 2 0 0 0-2-2H6a3 3 0 0 0 0 6h14v9a1 1 0 0 1-1 1H6a3 3 0 0 1-3-3V7M20 12h-5v4h5"/>,
    chart: <path d="M4 4v16h16M8 15l4-5 4 3 4-7"/>,
    settings: <><path d="M4 6h16M4 12h16M4 18h16"/><circle cx="9" cy="6" r="2"/><circle cx="16" cy="12" r="2"/><circle cx="8" cy="18" r="2"/></>,
    eye: <><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></>,
    eyeoff: <path d="M3 3l18 18M10 5a11 11 0 0 1 12 7 16 16 0 0 1-3 4M6 6a16 16 0 0 0-4 6s3 7 10 7a12 12 0 0 0 5-1"/>,
    bell: <path d="M18 8a6 6 0 0 0-12 0c0 7-2 7-2 9h16c0-2-2-2-2-9M10 21h4"/>,
    close: <path d="m6 6 12 12M6 18 18 6"/>,
    chevron: <path d="m9 5 7 7-7 7"/>,
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name] ?? paths.settings}</svg>;
}
