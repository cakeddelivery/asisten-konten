import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { anchorTitle, signRequest } from '../src/lib/tiktok-shop';

test('requests are signed as TikTok Shop documents: secret + path + sorted params + body + secret, HMAC-SHA256', () => {
  const secret = 's3cret';
  const query = { timestamp: '1623812664', app_key: '38abcd', sign: 'old', access_token: 'x', page_size: '20' };
  const expected = createHmac('sha256', secret).update(secret + '/affiliate_creator/202405/showcases/products' + 'app_key38abcdpage_size20timestamp1623812664' + '{"a":1}' + secret).digest('hex');
  assert.equal(signRequest('/affiliate_creator/202405/showcases/products', query, '{"a":1}', secret), expected);
  // Multipart uploads sign without the body.
  const noBody = createHmac('sha256', secret).update(secret + '/p' + 'app_keyk' + secret).digest('hex');
  assert.equal(signRequest('/p', { app_key: 'k' }, undefined, secret), noBody);
});

test('the anchor title is under 30 characters, without punctuation or emoji', () => {
  assert.equal(anchorTitle('Sewa Playbox PS3/PS4 – area Lamongan!! 🎮 murah'), 'Sewa Playbox PS3 PS4 area');
  assert.ok(anchorTitle('Kopi Susu Aren 250ml').length < 30);
  assert.equal(anchorTitle('🎮🎮'), 'Lihat produk');
});

test('a creator connects, and at the posting time the video goes out through TikTok Shop with its yellow cart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'asiko-tts-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  const origin = 'https://asiko.example';
  Object.assign(process.env, { ASKO_PRIVATE_ORIGIN: origin, ASKO_DB_PATH: join(dir, 'db.sqlite'), ASKO_STORAGE_KEY: 'a'.repeat(64),
    ASKO_PRIVATE_PASSWORD: 'shop-password-that-is-long-enough-123456', TIKTOK_SHOP_APP_KEY: 'appkey1', TIKTOK_SHOP_APP_SECRET: 'appsecret1',
    TIKTOK_SHOP_REDIRECT_URI: origin + '/api/integrations/tiktok-shop/callback' });
  const auth = { authorization: 'Basic ' + Buffer.from('owner:' + process.env.ASKO_PRIVATE_PASSWORD).toString('base64') };
  const calls: { url: string; method: string; headers: Record<string, string> }[] = [];
  t.mock.method(globalThis, 'fetch', (async (input: string, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? 'GET', headers: Object.fromEntries(new Headers(init?.headers).entries()) });
    if (url.startsWith('https://auth.tiktok-shops.com/api/v2/token/get')) return Response.json({ code: 0, data: { access_token: 'TTP_access', refresh_token: 'TTP_refresh',
      access_token_expire_in: Math.floor(Date.now() / 1000) + 7 * 86400, refresh_token_expire_in: Math.floor(Date.now() / 1000) + 60 * 86400, open_id: 'creator-9', user_type: 1, granted_scopes: ['creator.video.write'] } });
    if (url.includes('/affiliate_creator/202508/profiles')) return Response.json({ code: 0, data: { username: 'riwariwips', user_type: 'TIKTOK_SHOP_CREATOR', selection_region: 'ID' } });
    if (url.includes('/affiliate_creator/202505/videos/video_files')) return Response.json({ code: 0, data: { video_file: { id: 'file-1' } } });
    if (url.includes('/affiliate_creator/202607/videos')) return Response.json({ code: 0, data: { video: { id: 'v-1', quota: '3/day' } } });
    if (url.startsWith('https://vt.tokopedia.com/')) return new Response(null, { status: 200 });
    if (url.includes('/affiliate_creator/202509/videos/v-1/status')) return Response.json({ code: 0, data: { video: { id: 'v-1', post_status: 'SUCCESS' } } });
    throw new TypeError('unexpected ' + url);
  }) as unknown as typeof fetch);

  // 1. Connect: the state is made by the server and works once.
  const { GET: connect } = await import('../src/app/api/integrations/tiktok-shop/connect/route');
  const started = await connect(new Request(origin + '/api/integrations/tiktok-shop/connect', { headers: auth }));
  const location = new URL(started.headers.get('location')!);
  assert.equal(location.origin + location.pathname, 'https://shop.tiktok.com/alliance/creator/auth');
  assert.equal(location.searchParams.get('app_key'), 'appkey1');
  const state = location.searchParams.get('state')!;
  const { GET: callback } = await import('../src/app/api/integrations/tiktok-shop/callback/route');
  const back = await callback(new Request(`${origin}/api/integrations/tiktok-shop/callback?code=abc&state=${state}`, { headers: auth }));
  assert.match(back.headers.get('location')!, /shop=connected/);
  const again = await callback(new Request(`${origin}/api/integrations/tiktok-shop/callback?code=abc&state=${state}`, { headers: auth }));
  assert.match(again.headers.get('location')!, /shop=invalid/, 'a state is used once');
  const { GET: list } = await import('../src/app/api/integrations/tiktok-shop/route');
  const listed = await (await list(new Request(origin + '/api/integrations/tiktok-shop', { headers: auth }))).json();
  assert.deepEqual(listed.connections.map((item: { username: string; canPost: boolean }) => [item.username, item.canPost]), [['riwariwips', true]]);

  // 2. A profile with the yellow cart on, a product with its TikTok Shop ID, and a video due now.
  const { PUT } = await import('../src/app/dashboard/workspace-data/route');
  const draftId = 'b1b1b1b1-b1b1-4b1b-8b1b-b1b1b1b1b1b1';
  const product = { id: 'c1c1c1c1-c1c1-4c1c-8c1c-c1c1c1c1c1c1', persona: 'SELLER', category: 'Kuliner', name: 'Kopi Susu Aren 250ml!', knowledge: 'Kopi susu gula aren.', target: '', shopId: '1729592969712207012', weight: 1 };
  // A second product saved with only a share link that does not lead to a product page: its cart cannot be attached.
  const linkOnly = { ...product, id: 'c2c2c2c2-c2c2-4c2c-8c2c-c2c2c2c2c2c2', name: 'Mukena Safwah', target: 'https://vt.tokopedia.com/t/ZSnone/', shopId: '' };
  const heldDraftId = 'b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2';
  assert.equal((await PUT(new Request(origin + '/dashboard/workspace-data', { method: 'PUT', headers: { ...auth, origin, 'content-type': 'application/json' }, body: JSON.stringify({ version: 0, data: {
    profile: { name: 'Riwa', persona: 'SELLER', category: 'Kuliner', address: '', hours: '' }, products: [product, linkOnly],
    productionProfiles: [{ accountId: 'tt-1', videosPerDay: 1, duration: '10', resolution: '720p', recommendedTimes: ['19:00'], enabled: true, shopAnchor: true, shopCreatorId: 'creator-9' }],
    drafts: [{ id: draftId, caption: 'Pagi #kopi', scheduledAt: new Date(Date.now() + 3_600_000).toISOString(), tiktokAccountId: 'tt-1', product,
      brief: { title: 'Kopi', persona: 'SELLER', goal: 'x', audience: 'y', tone: 'Santai', duration: '10', resolution: '720p', restrictions: '-', cadence: '-', cta: 'Keranjang kuning' } },
      { id: heldDraftId, caption: 'Mukena #ramadan', scheduledAt: new Date(Date.now() + 7_200_000).toISOString(), tiktokAccountId: 'tt-1', product: linkOnly,
      brief: { title: 'Mukena', persona: 'SELLER', goal: 'x', audience: 'y', tone: 'Santai', duration: '10', resolution: '720p', restrictions: '-', cadence: '-', cta: 'Keranjang kuning' } }] } }) }))).status, 200);
  const { enqueueDirectJob, runDirectWorker, listDirectJobs } = await import('../src/lib/tiktok-direct-queue');
  assert.equal(enqueueDirectJob('d1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1', 'tt-1', 'Pagi #kopi', Date.now() - 1000, 10, Buffer.from('video-bytes'), draftId, 'tt-1'), true);

  // 3. The worker posts through TikTok Shop (upload, then post with the anchor), then reads the result.
  await runDirectWorker();
  const post = calls.find(call => call.url.includes('/affiliate_creator/202607/videos') && call.method === 'POST')!;
  assert.ok(post, 'posted through TikTok Shop');
  assert.equal(post.headers['x-tts-access-token'], 'TTP_access');
  const query = new URL(post.url).searchParams;
  assert.equal(query.get('app_key'), 'appkey1');
  assert.match(query.get('sign') ?? '', /^[0-9a-f]{64}$/);
  assert.ok(!calls.some(call => call.url.includes('open.tiktokapis.com')), 'not through the ordinary (private) Content Posting API');
  await runDirectWorker();
  const job = (listDirectJobs() as { id: string; state: string }[]).find(item => item.id === 'd1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1');
  assert.equal(job?.state, 'proof_pending'); // Shop SUCCESS tanpa bukti link dibuka

  // 4. The link-only product: held with a notice, never posted privately without its cart.
  const heldId = 'd2d2d2d2-d2d2-4d2d-8d2d-d2d2d2d2d2d2';
  assert.equal(enqueueDirectJob(heldId, 'tt-1', 'Mukena #ramadan', Date.now() - 500, 10, Buffer.from('video-bytes'), heldDraftId, 'tt-1'), true);
  const before = calls.length;
  await runDirectWorker();
  assert.ok(calls.slice(before).some(call => call.url.startsWith('https://vt.tokopedia.com/')), 'the share link was followed for an ID');
  assert.ok(!calls.slice(before).some(call => call.url.includes('open.tiktokapis.com') || call.url.includes('/affiliate_creator/202607/videos')), 'nothing was posted');
  const held = (listDirectJobs() as { id: string; state: string }[]).find(item => item.id === heldId);
  assert.equal(held?.state, 'review');
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  assert.equal((db.prepare('SELECT code FROM direct_job_error WHERE id=?').get(heldId) as { code: string }).code, 'cart_unavailable');
  db.close();
  const { noticesFor } = await import('../src/lib/notifier');
  const notice = noticesFor([{ draftId: heldDraftId, scheduledAt: new Date().toISOString(), state: 'post_failed', reason: 'cart_unavailable', title: 'Mukena' }], undefined)[0];
  assert.match(notice.title + notice.body, /keranjang kuning.*ID produk/);
  // The owner fixes the product, then "Coba posting lagi" sends it again.
  const { retryBrowserPost } = await import('../src/lib/tiktok-direct-queue');
  assert.equal(retryBrowserPost(heldDraftId), true);
  assert.equal((listDirectJobs() as { id: string; state: string }[]).find(entry => entry.id === heldId)?.state, 'scheduled');
});
