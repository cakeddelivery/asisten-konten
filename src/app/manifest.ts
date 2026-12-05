import type { MetadataRoute } from 'next';

// Asiko as an installable app (PWA): "Tambahkan ke Layar Utama" on a phone, "Instal" in Chrome on a PC. Push
// notifications on an iPhone only work in the installed app.
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/dashboard',
    name: 'Asiko — Asisten konten',
    short_name: 'Asiko',
    description: 'Konten TikTok otomatis: ide, naskah, render, dan posting terjadwal.',
    start_url: '/dashboard',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#F8F7F4',
    theme_color: '#FF5A00',
    lang: 'id',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
