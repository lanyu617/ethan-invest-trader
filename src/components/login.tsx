'use client';
import { useState } from 'react';
import { Button, Field, Icon } from './ui';
import { errorMessage } from '../lib/client-api';
import { BrandMark } from './brand-mark';
export function Login({ message, onLogin }: { message: string; onLogin: (username: string, password: string) => Promise<void> }) {
  const [show,toggle]=useState(false);
  const [error, setError] = useState(''); const [pending, setPending] = useState(false);
  return <main id="main" className="login-page"><section className="login-panel"><div className="brand"><BrandMark/><strong>ETHAN<span>Trader</span></strong></div><h1>登录账户</h1><p className="login-intro">查看持仓、跟踪收益，比较模拟策略。</p>
    <form id="login-form" onSubmit={async event => { event.preventDefault(); if (pending) return; const form = event.currentTarget; const fields = new FormData(form); setPending(true); setError(''); try { await onLogin(String(fields.get('username')), String(fields.get('password'))); form.reset(); } catch (e) { setError(errorMessage(e)); } finally { setPending(false); } }}>
      <Field label="账号" name="username" type="text" autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={100} required/>
      <div className="password-field"><Field label="密码" name="password" type={show?'text':'password'} autoComplete="current-password" maxLength={256} required/>
      <button className="icon-button" type="button" aria-label={show?'隐藏密码':'显示密码'} aria-pressed={show} onClick={()=>toggle(!show)}><Icon name={show?'eyeoff':'eye'} size={18}/></button></div>
      <p id="login-error" className="login-message" role="alert">{error || message}</p><Button type="submit" kind="primary full" disabled={pending}>{pending ? '正在登录…' : '登录'}</Button>
    </form></section></main>;
}
