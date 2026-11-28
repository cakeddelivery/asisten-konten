// Diagnostic: calls the AI provider the same way aiVideoDirection does and prints what comes back.
// Usage: ASKO_AI_API_KEY=... node scripts/ai-direction-probe.mjs
const url = (process.env.ASKO_AI_URL ?? 'https://api.kelontongai.id/v1').replace(/\/$/, '');
const key = process.env.ASKO_AI_API_KEY;
if (!key) { console.log('no key'); process.exit(1); }
const user = [
  'Tulis naskah lisan video TikTok tentang Sewa Playbox PS3.',
  'Produk: Sewa Playbox PS3 di Lamongan. Unit lengkap dengan 2 stik, pilihan game populer, dan bisa dibooking harian. Cocok untuk main bareng teman atau acara kecil di rumah.',
  'Nada: Santai dan akrab. Audiens: Gamers di Lamongan yang ingin main PS3 tanpa beli konsol.',
  'Ajakan di akhir: WhatsApp.',
  'Aturan: "lines" berisi 5-6 kalimat Bahasa Indonesia pendek (maksimal 9 kata), tanpa bahasa Inggris, tanpa klaim di luar deskripsi produk, kalimat terakhir adalah ajakan sesuai kolom Ajakan.',
  '"product_notes" adalah SATU kalimat ringkas FAKTA PRODUK dari deskripsi (bukan ringkasan tugas), maksimal 20 kata.',
  'Jawab hanya JSON: {"lines": string[], "product_notes": string}',
].join('\n');
const messages = [
  { role: 'system', content: 'Kamu penulis naskah video TikTok Indonesia. Jawab HANYA dengan JSON objek, tanpa teks lain.' },
  { role: 'user', content: user },
];
for (const maxTokens of [500, 300]) {
  const started = Date.now();
  try {
    const response = await fetch(url + '/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
      body: JSON.stringify({ model: 'deepseek-v4.1-flash', messages, temperature: 0.7, max_tokens: maxTokens, response_format: {type:'json_object'} }),
      signal: AbortSignal.timeout(40_000),
    });
    const data = await response.json();
    const choice = data?.choices?.[0];
    console.log(`\n=== max_tokens=${maxTokens} status=${response.status} ${Date.now() - started}ms finish=${choice?.finish_reason} ===`);
    console.log('content:', JSON.stringify(choice?.message?.content ?? null));
    if (data?.error) console.log('provider error:', JSON.stringify(data.error));
  } catch (error) { console.log(`\n=== max_tokens=${maxTokens} FAILED ${Date.now() - started}ms: ${error.message}`); }
}