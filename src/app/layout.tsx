import type { Metadata } from 'next';
import './globals.css';
export const metadata: Metadata = { title: 'AsKO — Tim konten AI untuk bisnis Anda', description: 'Dari satu briefing jadi konten TikTok. Kenali AsKO, asisten konten otomatis untuk affiliator, seller, bisnis jasa, dan UMKM.' };
export default function RootLayout({children}: Readonly<{children:React.ReactNode}>) {
 return <html lang="id"><body>{children}</body></html>;
}
