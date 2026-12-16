import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { cleanTimes, nextRecommendedSlot, recommendedTimes } from '../src/lib/domain';

function clip(dir: string, name: string) {
  const file = join(dir, name);
  execFileSync('ffmpeg', ['-y', '-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=720x1280:rate=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-ac', '2', file], { windowsHide: true });
  return new File([readFileSync(file)], name, { type: 'video/mp4' });
}
const wibClock = (iso: string) => new Date(Date.parse(iso) + 7 * 3_600_000).toISOString().slice(11, 16);

test('posting times: Asiko suggests, the account decides', () => {
  assert.deepEqual(recommendedTimes(1), ['19:00'], '1 video a day starts at 19.00 WIB');
  assert.equal(recommendedTimes(10).length, 10, 'ten a day get ten times');
  assert.deepEqual(cleanTimes(['20:30', '07:30', '20:30', '25:00', '']), ['07:30', '20:30'], 'typed times are cleaned and ordered');
  const now = Date.parse('2026-12-01T10:00:00+07:00');
  assert.equal(wibClock(nextRecommendedSlot(now, ['07:30', '20:30'])), '20:30', 'the next brief takes the account\'s own next time');
  assert.equal(wibClock(nextRecommendedSlot(now, ['07:30', '20:30'], [new Date(Date.parse('2026-12-01T20:30:00+07:00')).toISOString()])), '07:30', 'a taken time moves to the next one');
});

test('from product and brief to a TikTok post at the chosen time, with nothing pressed in between', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'asiko-e2e-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const origin = 'https://asiko.example';
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  Object.assign(process.env, { ASKO_PRIVATE_ORIGIN: origin, ASKO_DB_PATH: join(dir, 'db.sqlite'), ASKO_STORAGE_KEY: '5'.repeat(64),
    ASKO_PRIVATE_PASSWORD: 'e2e-password-that-is-long-enough-123456', TIKTOK_DIRECT_POST: 'true',
    TIKTOK_CLIENT_KEY: 'test-key', TIKTOK_CLIENT_SECRET: 'test-secret', TIKTOK_REDIRECT_URI: origin + '/api/integrations/tiktok/callback' });
  const auth = { authorization: 'Basic ' + Buffer.from('owner:' + process.env.ASKO_PRIVATE_PASSWORD).toString('base64'), origin, 'content-type': 'application/json' };
  const posted: { privacy?: string; caption?: string }[] = [];
  let uploaded = 0;
  t.mock.method(globalThis, 'fetch', (async (input: URL | Request | string, options?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith('/oauth/token/')) return Response.json({ open_id: 'creator-1', access_token: 'token', refresh_token: 'refresh', expires_in: 86400, refresh_expires_in: 31_536_000, scope: 'user.info.basic,video.upload,video.publish' });
    if (url.includes('/user/info/')) return Response.json({ data: { user: { open_id: 'creator-1', display_name: 'Kopi Pagi', username: 'kopipagi' } } });
    if (url.endsWith('/creator_info/query/')) return Response.json({ error: { code: 'ok' }, data: { creator_username: 'kopipagi', privacy_level_options: ['SELF_ONLY'], max_video_post_duration_sec: 60 } });
    if (url.endsWith('/video/init/')) {
      const body = JSON.parse(String(options?.body));
      posted.push({ privacy: body.post_info.privacy_level, caption: body.post_info.title });
      return Response.json({ error: { code: 'ok' }, data: { publish_id: 'p-1', upload_url: 'https://open-upload.tiktokapis.com/file' } });
    }
    if (url.endsWith('/file')) { uploaded++; return new Response(null, { status: 201 }); }
    if (url.endsWith('/status/fetch/')) return Response.json({ error: { code: 'ok' }, data: { status: 'PUBLISH_COMPLETE' } });
    throw Error('unexpected request: ' + url);
  }) as unknown as typeof fetch);

  // 1. TikTok is connected.
  const { connectTikTok, tiktokConfig, tiktokAccountId } = await import('../src/lib/tiktok');
  await connectTikTok('code', tiktokConfig()!);
  const accountId = tiktokAccountId()!;
  assert.ok(accountId);

  // 2. A product, the account's own posting times, and a brief for a time the person picked (tomorrow 20.30 WIB).
  const tomorrow = new Date(Date.now() + 7 * 3_600_000 + 86_400_000).toISOString().slice(0, 10);
  const scheduledAt = new Date(`${tomorrow}T20:30:00+07:00`).toISOString();
  const product = { id: '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f', persona: 'SELLER', category: 'Kuliner', name: 'Kopi Susu Aren', knowledge: 'Kopi susu gula aren 250 ml.', target: '', shopId: '1729384756', weight: 1 };
  const draftId = '12121212-1212-4121-8121-121212121212';
  const { PUT } = await import('../src/app/dashboard/workspace-data/route');
  const stored = await PUT(new Request(origin + '/dashboard/workspace-data', { method: 'PUT', headers: auth, body: JSON.stringify({ version: 0, data: {
    profile: { name: 'Kopi Pagi', persona: 'SELLER', category: 'Kuliner', address: '', hours: '' }, products: [product],
    productionProfiles: [{ accountId, videosPerDay: 3, duration: '10', resolution: '720p', recommendedTimes: ['07:30', '12:15', '20:30'], enabled: true }],
    drafts: [{ id: draftId, caption: 'Pagi kamu butuh ini #kopisusu', scheduledAt, tiktokAccountId: accountId, product,
      brief: { title: 'Kopi Susu Aren', persona: 'SELLER', goal: 'Teman pagi', audience: 'Pekerja', tone: 'Santai', duration: '10', resolution: '720p', restrictions: '-', cadence: '-', cta: 'Keranjang kuning' } }] } }) }));
  assert.equal(stored.status, 200);

  // 3. Saving the brief queues the render by itself, due at the posting time.
  const { POST: schedule } = await import('../src/app/api/production/schedule/route');
  const queued = await schedule(new Request(origin + '/api/production/schedule', { method: 'POST', headers: auth, body: JSON.stringify({ draftId }) }));
  assert.equal(queued.status, 200);
  assert.equal((await queued.json()).scheduledAt, scheduledAt);
  const { claimConnectorJob, listConnectorJobs, getConnectorJob } = await import('../src/lib/connector-jobs');
  const [job] = listConnectorJobs();
  assert.equal(job.draftId, draftId);
  assert.equal(job.dueAt, Date.parse(scheduledAt));

  // 4. The connector takes the job as soon as its post is within RENDER_AHEAD_MS (a week), renders, and sends the
  // clips back.
  const { RENDER_AHEAD_MS } = await import('../src/lib/render-ahead');
  assert.equal(claimConnectorJob(Date.parse(scheduledAt) - RENDER_AHEAD_MS - 3_600_000), undefined);
  assert.equal(claimConnectorJob(Date.parse(scheduledAt) - RENDER_AHEAD_MS + 3_600_000)?.id, job.id);
  // That claim was made at a simulated past time, so its lease has run
  // out; claiming again now (the render really starting) issues the
  // lease the deliver presents.
  const lease = claimConnectorJob(Date.now());
  assert.equal(lease?.id, job.id);
  const { briefForDraft } = await import('../src/lib/connector-deliver');
  assert.equal(briefForDraft(draftId)?.product?.name, 'Kopi Susu Aren', 'the connector receives the product with the brief');
  const form = new FormData();
  for (const name of ['a.mp4', 'b.mp4']) { form.append('clip', clip(dir, name)); form.append('duration', '2'); }
  const { POST: deliver } = await import('../src/app/api/connector/deliver/route');
  const delivered = await deliver(new Request(origin + '/api/connector/deliver', { method: 'POST', headers: { authorization: auth.authorization, 'x-asko-job': job.id, 'x-asko-lease': lease!.leaseToken }, body: form }));
  assert.equal(delivered.status, 202, JSON.stringify(await delivered.clone().json()));
  assert.equal(getConnectorJob(job.id)?.state, 'done');
  const { listDirectJobs, runDirectWorker } = await import('../src/lib/tiktok-direct-queue');
  const waiting = listDirectJobs()[0] as { due: number; state: string };
  assert.deepEqual([waiting.due, waiting.state], [Date.parse(scheduledAt), 'scheduled']);

  // 5. Before the time nothing is posted; at 20.30 WIB the video is uploaded to TikTok.
  await runDirectWorker();
  assert.equal(posted.length, 0, 'not before its time');
  t.mock.method(Date, 'now', () => Date.parse(scheduledAt) + 1000);
  await runDirectWorker();
  assert.equal(posted.length, 1, JSON.stringify(listDirectJobs()));
  assert.equal(uploaded, 1);
  assert.equal(posted[0].privacy, 'SELF_ONLY', 'posted privately, as TikTok allows for an app that has not passed its audit');
  assert.match(posted[0].caption ?? '', /Pagi kamu butuh ini/);
  for (let i = 0; i < 3 && (listDirectJobs()[0] as { state: string }).state !== 'PUBLISH_COMPLETE'; i++) await runDirectWorker();
  assert.equal((listDirectJobs()[0] as { state: string }).state, 'PUBLISH_COMPLETE', 'TikTok confirmed the post');
});
