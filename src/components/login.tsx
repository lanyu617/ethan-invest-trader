'use client';
import { useState } from 'react';
import { Button, Field } from './ui';
import { errorMessage } from '../lib/client-api';
import { BrandMark } from './brand-mark';
export function Login({ message, onLogin }: { message: string; onLogin: (username: string, password: string) => Promise<void> }) {
  const [error, setError] = useState(''); const [pending, setPending] = useState(false);
  return <main id="main" className="login-page"><div className="brand"><BrandMark/><strong>ETHAN</strong></div><header className="page-intro"><div className="eyebrow">PRIVATE WORKSPACE</div><h1>登录工作台</h1></header>
    <form id="login-form" onSubmit={async event => { event.preventDefault(); if (pending) return; const form = event.currentTarget; const fields = new FormData(form); setPending(true); setError(''); try { await onLogin(String(fields.get('username')), String(fields.get('password'))); form.reset(); } catch (e) { setError(errorMessage(e)); } finally { setPending(false); } }}>
      <Field label="账号" name="username" type="text" autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={100} required/>
      <Field label="密码" name="password" type="password" autoComplete="current-password" maxLength={256} required/>
      <p id="login-error" className="login-message" role="alert">{error || message}</p><Button type="submit" kind="primary full" disabled={pending}>{pending ? '正在登录…' : '登录'}</Button>
    </form><p className="section-note">私人账户 · 不开放注册</p></main>;
}
