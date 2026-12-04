// Relay Gemini untuk Asiko (Cloudflare Worker, paket gratis).
// Google menolak lokasi server Asiko untuk Gemini API. Worker ini meneruskan permintaan Gemini dari server Asiko
// lewat Cloudflare, dari wilayah yang didukung. Hanya alamat Gemini yang diteruskan, dan hanya bila alamatnya
// diawali rahasia RELAY_SECRET, jadi orang lain tidak bisa memakai relay ini.
// Key Gemini tidak disimpan di sini: ia ikut di setiap permintaan (header x-goog-api-key) dan langsung diteruskan.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const prefix = '/' + (env.RELAY_SECRET || '') + '/v1beta/';
    if (!env.RELAY_SECRET || env.RELAY_SECRET.length < 16 || !url.pathname.startsWith(prefix)) return new Response('Not found', { status: 404 });
    const target = 'https://generativelanguage.googleapis.com/v1beta/' + url.pathname.slice(prefix.length) + url.search;
    const headers = new Headers();
    for (const name of ['content-type', 'x-goog-api-key']) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
    return fetch(target, { method: request.method, headers, body: ['GET', 'HEAD'].includes(request.method) ? undefined : request.body });
  },
};
