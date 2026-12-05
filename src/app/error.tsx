'use client';
export default function ErrorPage({ reset }: { reset: () => void }) {
  return <main className="login-page"><h1>暂时无法打开</h1><p>请重试，已保存的记录仍在云端。</p><button className="button primary" onClick={reset}>重试</button></main>;
}
