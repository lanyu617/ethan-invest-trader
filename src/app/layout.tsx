import type { Metadata, Viewport } from 'next';
import './globals.css';
export const metadata: Metadata = {
  title: 'ETHAN INVEST TRADER', description: 'TQQQ 持仓与收益记录',
  robots: { index: false, follow: false }, manifest: '/manifest.webmanifest',
  icons: { icon: '/icons/icon-192.png', apple: '/icons/apple-touch-icon.png' },
  appleWebApp: { capable: true, title: 'ETHAN TRADER', statusBarStyle: 'black-translucent' },
};
export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover', themeColor: '#242943' };
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <html lang="zh-CN"><body><a className="skip-link" href="#main">跳转到内容</a>{children}<noscript>请启用 JavaScript 以打开工作台。</noscript></body></html>;
}
