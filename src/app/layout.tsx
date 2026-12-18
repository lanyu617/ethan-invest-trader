import type { Metadata, Viewport } from 'next';
import './globals.css';
export const metadata: Metadata = {
  title: 'ETHAN INVEST TRADER', description: 'TQQQ 持仓与收益记录',
  robots: { index: false, follow: false }, manifest: '/manifest.webmanifest',
  icons: {
    icon: [
      { url: '/favicon.ico?v=4', sizes: '16x16 32x32 48x48', type: 'image/x-icon' },
      { url: '/icons/icon-192.png?v=4', sizes: '192x192', type: 'image/png' },
      { url: '/icons/brand.svg?v=4', sizes: 'any', type: 'image/svg+xml' },
    ],
    apple: { url: '/icons/apple-touch-icon.png?v=4', sizes: '180x180' },
  },
  // Keep installed iOS content below the status bar and Dynamic Island.
  appleWebApp: { capable: true, title: 'ETHAN TRADER', statusBarStyle: 'default' },
};
export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'contain', themeColor: '#ffffff' };
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <html lang="zh-CN"><body><a className="skip-link" href="#main">跳转到内容</a>{children}<noscript>请启用 JavaScript 以打开工作台。</noscript></body></html>;
}
