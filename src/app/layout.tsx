import type { Metadata, Viewport } from 'next';
import { themeScript } from '@/lib/theme';
import './globals.css';
import { PwaRegister } from '@/components/pwa-register';

export const metadata: Metadata = {
  title: 'Asiko — Asisten konten TikTok untuk seller & affiliate',
  description: 'Satu brief jadi video TikTok yang dirender di PC Anda dan tayang sesuai jadwal. Asiko, asisten konten untuk seller, affiliator, bisnis jasa, dan UMKM.',
  icons: { icon: [{ url: '/asiko-icon.svg', type: 'image/svg+xml' }, { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }], apple: '/icons/apple-touch-icon.png' },
  appleWebApp: { capable: true, title: 'Asiko', statusBarStyle: 'default' },
};
export const viewport: Viewport = {
  themeColor: [{ media: '(prefers-color-scheme: light)', color: '#F8F7F4' }, { media: '(prefers-color-scheme: dark)', color: '#181A1F' }],
  viewportFit: 'cover',
};
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="id" suppressHydrationWarning>
    <head>
      <script dangerouslySetInnerHTML={{ __html: themeScript }}/>
      <link rel="preconnect" href="https://fonts.googleapis.com"/>
      <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin=""/>
      {/* eslint-disable-next-line @next/next/no-page-custom-font */}
      <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Plus+Jakarta+Sans:wght@500;600;700;800&display=swap"/>
    </head>
    <body>{children}<PwaRegister/></body>
  </html>;
}
