export function editStyle(persona: string, tone = '') {
  const calm = /tenang|lembut|pelan/i.test(tone);
  switch (persona) {
    case 'AFFILIATOR':
      return { fade: calm ? 0.12 : 0, voice: 'Ceritakan manfaat produk seperti rekomendasi kepada teman. Jangan mengarang pengalaman pribadi.' };
    case 'SELLER':
      return { fade: calm ? 0.18 : 0, voice: 'Kenalkan produk dan manfaat yang tercantum di katalog dengan jelas dan lugas.' };
    case 'SERVICE':
      return { fade: 0.16, voice: 'Jelaskan masalah pelanggan dan cara layanan membantu dengan nada hangat dan meyakinkan.' };
    case 'UMKM_OFFLINE':
      return { fade: 0.22, voice: 'Ajak penonton berkunjung dengan nada akrab. Sebutkan lokasi atau reservasi hanya jika tersedia.' };
    default:
      return { fade: 0, voice: 'Jelaskan tujuan dan ajakan dari briefing.' };
  }
}
