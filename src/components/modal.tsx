'use client';
import { useEffect, useRef, type ReactNode } from 'react';
import { Icon } from './ui';
export function Modal({ title, subtitle, children, onClose, busy = false }: { title: string; subtitle?: string; children: ReactNode; onClose: () => void; busy?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!; const focus = document.activeElement as HTMLElement | null;
    dialog.showModal(); const overflow = document.body.style.overflow; document.body.style.overflow = 'hidden';
    return () => { dialog.close(); document.body.style.overflow = overflow; focus?.focus({ preventScroll: true }); };
  }, []);
  return <dialog ref={ref} id="sheet" aria-labelledby="sheet-title" onCancel={event => { event.preventDefault(); if (!busy) onClose(); }} onClick={event => { if (event.target !== ref.current || busy) return; const r = ref.current!.getBoundingClientRect(); if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) onClose(); }}>
    <div className="sheet-head"><div className="sheet-handle"/><div className="between"><div><h2 id="sheet-title">{title}</h2>{subtitle && <p>{subtitle}</p>}</div><button type="button" className="icon-button" data-action="close-modal" aria-label="关闭弹窗" disabled={busy} onClick={onClose}><Icon name="close"/></button></div></div><div className="sheet-body">{children}</div>
  </dialog>;
}
