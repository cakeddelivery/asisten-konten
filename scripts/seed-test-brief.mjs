// Seeds ONE test brief (with a product, AI caption and AI direction) into the private workspace so the whole
// automatic pipeline can be exercised end to end. Usage:
//   ASKO_PRIVATE_PASSWORD=... node scripts/seed-test-brief.mjs [minutesUntilPost]
// Nothing is sent to TikTok here; the scheduler picks the brief up like any other.
const base = 'http://127.0.0.1:3000';
const password = process.env.ASKO_PRIVATE_PASSWORD;
const origin = process.env.ASKO_PRIVATE_ORIGIN;
if (!password || !origin) { console.log('missing ASKO_PRIVATE_PASSWORD / ASKO_PRIVATE_ORIGIN'); process.exit(1); }
const auth = 'Basic ' + Buffer.from('owner:' + password).toString('base64');
const headers = { authorization: auth, 'content-type': 'application/json', origin };
const minutes = Number(process.argv[2] ?? 6);
const product = {
  id: crypto.randomUUID(), persona: 'SERVICE', category: 'Jasa hiburan', name: 'Sewa Playbox PS3',
  knowledge: 'Sewa Playbox PS3 di Lamongan. Unit lengkap dengan 2 stik, pilihan game populer, dan bisa dibooking harian. Cocok untuk main bareng teman atau acara kecil di rumah. Pengiriman dan penjemputan bisa diatur, info ongkir ditanyakan lewat WhatsApp.',
  target: '', shopId: '', weight: 100,
};
const brief = {
  title: 'Sewa Playbox PS3', persona: 'SERVICE',
  goal: 'Menawarkan sewa Playbox PS3 untuk main bareng teman di rumah',
  audience: 'Gamers di Lamongan yang ingin main PS3 tanpa beli konsol',
  tone: 'Santai dan akrab', duration: '20', resolution: '360p',
  restrictions: 'Jangan sebut harga pasti, hanya ajak tanya lewat WhatsApp.',
  cadence: 'Slot rekomendasi berikutnya', cta: 'WhatsApp',
};
const workspace = await (await fetch(base + '/dashboard/workspace-data', { headers })).json();
if (!workspace?.data) { console.log('workspace unavailable', workspace); process.exit(1); }
const data = workspace.data;
const profile = (data.productionProfiles ?? [])[0];
if (!profile) { console.log('no production profile: open Pengaturan and save the production settings first'); process.exit(1); }
const captionResponse = await fetch(base + '/api/production/caption', {
  method: 'POST', headers,
  body: JSON.stringify({ ...brief, product: { name: product.name, knowledge: product.knowledge, category: product.category } }),
});
const caption = await captionResponse.json();
if (!captionResponse.ok) { console.log('caption failed', caption); process.exit(1); }
const draftId = crypto.randomUUID();
const scheduledAt = new Date(Date.now() + minutes * 60_000).toISOString();
const draft = { id: draftId, brief, caption: caption.caption, scheduledAt, tiktokAccountId: profile.accountId, product,
  ...(caption.direction ? { direction: caption.direction } : {}) };
const next = { profile: data.profile, drafts: [draft, ...data.drafts], products: [product, ...(data.products ?? [])],
  productionProfiles: data.productionProfiles };
const saved = await fetch(base + '/dashboard/workspace-data', {
  method: 'PUT', headers, body: JSON.stringify({ version: workspace.version, data: next }),
});
if (!saved.ok) { console.log('save failed', saved.status, await saved.text()); process.exit(1); }
console.log('saved. version', (await saved.json()).version);
console.log('draftId', draftId);
console.log('post at  ', new Date(scheduledAt).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }), 'WIB');
console.log('caption   ', caption.source, '| direction', caption.direction ? caption.direction.lines.length + ' lines' : 'none');
console.log('--- caption ---\n' + caption.caption);
if (caption.direction) console.log('--- spoken lines ---\n' + caption.direction.lines.map(line => '  - ' + line).join('\n'));