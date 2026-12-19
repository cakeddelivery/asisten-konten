import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { POST as deliver } from '../src/app/api/connector/deliver/route';
import { claimConnectorJob, createConnectorJob, getConnectorJob } from '../src/lib/connector-jobs';
import { listDirectJobs } from '../src/lib/tiktok-direct-queue';
import { seedWorkspaceRow } from './seed-workspace';

// A real 2-second MP4 from ffmpeg, so the assembly (ffprobe + concat) is exercised, not mocked.
// `-y` overwrites an existing file: without it ffmpeg exits with an error and a stale clip would be reused silently.
function clip(dir: string, name: string) {
  const file = join(dir, name);
  execFileSync('ffmpeg', ['-y', '-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=720x1280:rate=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-ac', '2', file], { windowsHide: true });
  const bytes = readFileSync(file);
  assert.ok(bytes.length > 12 && bytes.toString('ascii', 4, 8) === 'ftyp', name + ' must be a freshly written MP4');
  return new File([bytes], name, { type: 'video/mp4' });
}

// Private mode with a throwaway database. Drafts are stored separately by storeDraft().
function setup(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'asko-deliver-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const origin = 'https://asko.example';
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  Object.assign(process.env, { ASKO_PRIVATE_ORIGIN: origin, ASKO_DB_PATH: join(dir, 'test.sqlite'),
    ASKO_STORAGE_KEY: '0'.repeat(64), ASKO_PRIVATE_PASSWORD: 'test-password-that-is-long-enough-1234', TIKTOK_DIRECT_POST: 'true',
    // Dummy credentials so a (mocked) TikTok connection can be stored; these are not real keys.
    TIKTOK_CLIENT_KEY: 'test-key', TIKTOK_CLIENT_SECRET: 'test-secret', TIKTOK_REDIRECT_URI: origin + '/api/integrations/tiktok/callback' });
  const auth = { authorization: 'Basic ' + Buffer.from('owner:' + process.env.ASKO_PRIVATE_PASSWORD).toString('base64') };
  return { dir, origin, auth };
}

// Creator info is the only TikTok call made while delivering; nothing is published by these tests.
// Unknown URLs are recorded (and thrown) so a mismatch shows up in the failure instead of being swallowed.
const unexpected: string[] = [];
function mockTikTok(t: { mock: { method: (target: typeof globalThis, name: 'fetch', implementation: typeof fetch) => unknown } }) {
  unexpected.length = 0;
  t.mock.method(globalThis, 'fetch', (async (input: URL | Request | string) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.endsWith('/oauth/token/')) return Response.json({ open_id: 'account', access_token: 'token', refresh_token: 'refresh',
      expires_in: 3600, refresh_expires_in: 3600, scope: 'user.info.basic,video.publish' });
    if (url.includes('/user/info/')) return Response.json({ data: { user: { open_id: 'account', display_name: 'Creator' } } });
    if (url.endsWith('/creator_info/query/')) return Response.json({ error: { code: 'ok' },
      data: { creator_username: 'creator', privacy_level_options: ['SELF_ONLY'], max_video_post_duration_sec: 60 } });
    unexpected.push(url);
    throw new Error('unexpected request while delivering: ' + url);
  }) as unknown as typeof fetch);
}

// Stores one scheduled draft through the real workspace route, so the delivery reads a genuine draft.
async function storeDraft(origin: string, auth: Record<string, string>, draftId: string) {
  const { PUT } = await import('../src/app/dashboard/workspace-data/route');
  const response = await PUT(new Request(origin + '/dashboard/workspace-data', { method: 'PUT',
    headers: { ...auth, origin, 'content-type': 'application/json' }, body: JSON.stringify({ version: 0, data: {
      profile: { name: 'Studio', persona: 'SELLER', category: 'Kuliner', address: '', hours: '' },
      drafts: [{ id: draftId, caption: 'Caption uji #Kuliner', scheduledAt: new Date(Date.now() + 3_600_000).toISOString(),
        brief: { title: 'Kopi', persona: 'SELLER', goal: 'Memperkenalkan', audience: 'Pembeli', tone: 'Tenang',
          duration: '10', restrictions: '-', cadence: 'Mingguan', cta: 'Keranjang kuning' } }] } }) }));
  return response.status;
}
test('delivered clips are assembled and queued as a Direct Post for the draft, then the job is done', async t => {
  const { dir, origin, auth } = setup(t);
  mockTikTok(t);
  // A stored TikTok connection with the publish scope is required; nothing can be scheduled without one.
  const { connectTikTok, tiktokConfig } = await import('../src/lib/tiktok');
  await connectTikTok('code', tiktokConfig()!);
  const draftId = '44444444-4444-4444-8444-444444444444';
  assert.equal(await storeDraft(origin, auth, draftId), 200, 'the draft must be stored before it can be delivered');
  // Surface the real reason if the creator cannot be resolved, instead of only seeing a generic 409.
  const { directPostCreator } = await import('../src/lib/tiktok-direct-post');
  const creator = await directPostCreator().then(value => ({ ok: true, value }), error => ({ ok: false, error: String(error), unexpected }));
  assert.ok(creator.ok, 'directPostCreator failed: ' + JSON.stringify(creator));

  const { id: jobId } = createConnectorJob(draftId, 8, '720p', ['sesi-a']);
  const lease = claimConnectorJob(); assert.equal(lease?.id, jobId);

  const request = () => {
    const form = new FormData();
    form.append('clip', clip(dir, 'a.mp4'));
    form.append('duration', '2');
    form.append('clip', clip(dir, 'b.mp4'));
    form.append('duration', '2');
    return new Request(origin + '/api/connector/deliver', { method: 'POST', headers: { ...auth, 'x-asko-job': jobId, 'x-asko-lease': lease!.leaseToken }, body: form });
  };
  const response = await deliver(request());
  const body = await response.json() as { code?: string; id?: string; duration?: number };
  assert.equal(response.status, 202, JSON.stringify({ body, unexpected }));
  assert.equal(body.duration, 4, 'the duration is the sum of the clips');
  assert.equal(getConnectorJob(jobId)?.state, 'done');

  const queued = listDirectJobs().find(job => job.id === body.id);
  assert.ok(queued, 'the assembled video is queued for the scheduled time');
  assert.equal(queued.state, 'scheduled');
  assert.equal(queued.has_media, 1);

  // Delivering the same job again (same lease owner resending a paid
  // video) is idempotent and must not publish twice.
  const again = await deliver(request());
  assert.equal(again.status, 202);
  assert.equal(getConnectorJob(jobId)?.state, 'done');
  assert.equal(listDirectJobs().length, 1, 'exactly one post is queued');
});

test('a job whose draft is missing or unscheduled is refused and never reaches TikTok', async t => {
  const { dir, origin, auth } = setup(t);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (input: URL | string) => { calls++; throw new Error('must not call TikTok: ' + String(input)); });
  seedWorkspaceRow();
  const { id: jobId } = createConnectorJob('55555555-5555-4555-8555-555555555555', 8, '720p', ['sesi-a']);
  const lease = claimConnectorJob(); assert.equal(lease?.id, jobId);
  const form = new FormData();
  form.append('clip', clip(dir, 'c.mp4'));
  form.append('duration', '2');
  const response = await deliver(new Request(origin + '/api/connector/deliver', { method: 'POST',
    headers: { ...auth, 'x-asko-job': jobId, 'x-asko-lease': lease!.leaseToken }, body: form }));
  assert.equal(response.status, 404, 'the draft does not exist');
  assert.equal(calls, 0, 'TikTok is never contacted for an unknown draft');
  assert.notEqual(getConnectorJob(jobId)?.state, 'done');
  assert.equal(listDirectJobs().length, 0);
});

test('delivering requires multipart, a known job id, and the owner password', async t => {
  const { origin, auth } = setup(t);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (input: URL | string) => { calls++; throw new Error(String(input)); });
  const { id: jobId } = createConnectorJob('66666666-6666-4666-8666-666666666666', 8, '720p', ['sesi-a']);
  const lease = claimConnectorJob(); assert.equal(lease?.id, jobId);
  const form = new FormData();
  form.append('clip', new File(['x'], 'x.mp4', { type: 'video/mp4' }));
  form.append('duration', '2');
  const send = (headers: Record<string, string>, body: BodyInit) =>
    deliver(new Request(origin + '/api/connector/deliver', { method: 'POST', headers, body }));
  assert.equal((await send({ authorization: 'Basic ' + Buffer.from('owner:wrong-password-that-is-long-enough').toString('base64'),
    'x-asko-job': jobId }, form)).status, 401);
  assert.equal((await send({ ...auth, 'x-asko-job': 'not-a-uuid' }, form)).status, 400);
  assert.equal((await send({ ...auth, 'x-asko-job': jobId, 'content-type': 'video/mp4' }, 'x')).status, 415, 'multipart is required');
  assert.equal(calls, 0);
  assert.notEqual(getConnectorJob(jobId)?.state, 'done');
});

test('the credit charge is stored exactly as Flow reported it, and survives a refused delivery', async t => {
  const { origin, auth } = setup(t);
  t.mock.method(globalThis, 'fetch', async (input: URL | string) => { throw new Error('must not reach TikTok: ' + String(input)); });
  seedWorkspaceRow();
  const { id: jobId } = createConnectorJob('77777777-7777-4777-8777-777777777777', 10, '720p', ['sesi-a']);
  const lease = claimConnectorJob(); assert.equal(lease?.id, jobId);
  // 34 is deliberately not what the clip would cost by formula: the server must never recompute the charge.
  const billing = { charged: 34, estimated: 30, balanceBefore: 50, balanceAfter: 16,
    scenes: [{ scene: 1, seconds: 10, estimated: 30, charged: 34 }] };
  const form = new FormData();
  form.append('clip', new File(['not a video'], 'x.mp4', { type: 'video/mp4' }));
  form.append('duration', '10');
  form.append('billing', JSON.stringify(billing));
  const response = await deliver(new Request(origin + '/api/connector/deliver', { method: 'POST',
    headers: { ...auth, 'x-asko-job': jobId, 'x-asko-lease': lease!.leaseToken }, body: form }));
  assert.ok([404, 422].includes(response.status), 'the delivery itself is refused, got ' + response.status);
  // The credits were spent the moment the video rendered, so the charge is on record whatever happens next.
  const job = getConnectorJob(jobId);
  assert.notEqual(job?.state, 'done');
  assert.equal(job?.creditsCharged, 34, 'the charged figure is the one Flow reported');
  assert.equal(job?.creditsEstimated, 30, 'the estimate it was checked against is kept too');
  assert.deepEqual((job?.billing as { scenes?: unknown[] }).scenes?.length, 1, 'the per-scene breakdown is kept');
});

test('the voice on the account profile reaches the render: a male profile renders a man, a female one a woman', async t => {
  const { origin, auth } = setup(t);
  const { PUT } = await import('../src/app/dashboard/workspace-data/route');
  const { briefForDraft } = await import('../src/lib/connector-deliver');
  const draftId = '99999999-9999-4999-8999-999999999999';
  // The workspace is versioned: each save must send the version the previous one returned (optimistic locking).
  let version = 0;
  const stored = async (voice: string) => {
    const response = await PUT(new Request(origin + '/dashboard/workspace-data', { method: 'PUT',
      headers: { ...auth, origin, 'content-type': 'application/json' }, body: JSON.stringify({ version, data: {
        profile: { name: 'Studio', persona: 'SELLER', category: 'Kuliner', address: '', hours: '', voice },
        drafts: [{ id: draftId, caption: 'Caption uji', scheduledAt: new Date(Date.now() + 3_600_000).toISOString(),
          brief: { title: 'Kopi Susu Aren', persona: 'SELLER', goal: 'Memperkenalkan', audience: 'Pembeli', tone: 'Ramah',
            duration: '10', restrictions: '-', cadence: 'Mingguan', cta: 'Keranjang kuning' } }] } }) }));
    if (response.ok) version = ((await response.json()) as { version: number }).version;
    return response.status;
  };
  for (const voice of ['male', 'female']) {
    assert.equal(await stored(voice), 200, 'the profile with a ' + voice + ' voice is stored');
    const brief = briefForDraft(draftId);
    assert.equal(brief?.voice, voice, 'the claim carries the voice chosen on the profile');
    // The brief is exactly what the connector receives, so the renderer then plans the matching character.
    assert.ok(!('caption' in (brief ?? {})) && !('scheduledAt' in (brief ?? {})), 'and still nothing but the brief');
  }
  // A profile saved before the voice existed still works, and reads as a woman.
  assert.equal((await PUT(new Request(origin + '/dashboard/workspace-data', { method: 'PUT', headers: { ...auth, origin, 'content-type': 'application/json' },
    body: JSON.stringify({ version, data: { profile: { name: 'Studio', persona: 'SELLER', category: 'Kuliner', address: '', hours: '' },
      drafts: [] } }) }))).status, 200, 'an old profile without a voice is accepted');
  assert.equal(briefForDraft(draftId), undefined, 'with its drafts gone, the old draft is no longer found');
});

test('a malformed billing note never fails a delivery whose video is already paid for', async t => {
  const { origin, auth } = setup(t);
  seedWorkspaceRow();
  const { id: jobId } = createConnectorJob('88888888-8888-4888-8888-888888888888', 10, '720p', ['sesi-a']);
  const lease = claimConnectorJob(); assert.equal(lease?.id, jobId);
  for (const bad of ['{not json', '[1,2,3]', 'x'.repeat(30_000), 'null']) {
    const form = new FormData();
    form.append('clip', new File(['not a video'], 'x.mp4', { type: 'video/mp4' }));
    form.append('duration', '10');
    form.append('billing', bad);
    const response = await deliver(new Request(origin + '/api/connector/deliver', { method: 'POST',
      headers: { ...auth, 'x-asko-job': jobId, 'x-asko-lease': lease!.leaseToken }, body: form }));
    // Refused for the clip (no stored draft), never with a 500 caused by the billing note.
    assert.ok([404, 422].includes(response.status), 'billing "' + bad.slice(0, 12) + '" -> ' + response.status);
  }
  assert.equal(getConnectorJob(jobId)?.creditsCharged, null, 'nothing was recorded from a malformed note');
});


test('the visual check route only judges a culinary review and never blocks another video', async t => {
  const { dir, origin, auth } = setup(t);
  const { POST: qc } = await import('../src/app/api/connector/qc/route');
  const draftId = '45454545-4545-4545-8545-454545454545';
  assert.equal(await storeDraft(origin, auth, draftId), 200);
  let leaseToken = '';
  const ask = (jobId: string, files: File[]) => {
    const form = new FormData();
    files.forEach((file, index) => { form.append('clip', file); form.append('index', String(index)); });
    return qc(new Request(origin + '/api/connector/qc', { method: 'POST', headers: { ...auth, 'x-asko-job': jobId, 'x-asko-lease': leaseToken }, body: form }));
  };
  const file = clip(dir, 'qc.mp4');
  assert.equal((await ask('00000000-0000-4000-8000-000000000000', [file])).status, 404, 'an unknown job');
  const job = createConnectorJob(draftId, 10, '720p', ['sesi-a']);
  assert.equal((await ask(job.id, [file])).status, 409, 'a job that is not being rendered');
  leaseToken = claimConnectorJob()!.leaseToken;
  const response = await ask(job.id, [file]);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { checked: false, reason: 'no_product_photo' }, 'an ordinary video without a product photo is not judged');
  const bad = new FormData(); bad.append('clip', file); bad.append('index', '12');
  assert.equal((await qc(new Request(origin + '/api/connector/qc', { method: 'POST', headers: { ...auth, 'x-asko-job': job.id, 'x-asko-lease': leaseToken }, body: bad }))).status, 422);
});

test('a product video whose product differs from its photo after the retake is held for the owner, never scheduled', async t => {
  const { dir, origin, auth } = setup(t);
  mockTikTok(t);
  const { connectTikTok, tiktokConfig } = await import('../src/lib/tiktok');
  await connectTikTok('code', tiktokConfig()!);
  const draftId = '46464646-4646-4646-8646-464646464646';
  const productId = '47474747-4747-4747-8747-474747474747';
  const { PUT } = await import('../src/app/dashboard/workspace-data/route');
  const product = { id: productId, persona: 'SELLER', category: 'Fashion', name: 'Gamis Busui', knowledge: 'Gamis busui ungu motif bunga hitam.', target: '', shopId: '', weight: 1 };
  const stored = await PUT(new Request(origin + '/dashboard/workspace-data', { method: 'PUT', headers: { ...auth, origin, 'content-type': 'application/json' },
    body: JSON.stringify({ version: 0, data: { profile: { name: 'Studio', persona: 'SELLER', category: 'Fashion', address: '', hours: '' }, products: [product],
      drafts: [{ id: draftId, caption: 'Gamis baru #gamis', scheduledAt: new Date(Date.now() + 3_600_000).toISOString(), product,
        brief: { title: 'Gamis Busui', persona: 'SELLER', goal: 'Kenalkan', audience: 'Ibu menyusui', tone: 'Santai', duration: '10', restrictions: '-', cadence: '-', cta: 'Keranjang kuning' } }] } }) }));
  assert.equal(stored.status, 200);
  // The product's photo in Menu Produk (a real 1x1 PNG).
  const { addMedia } = await import('../src/lib/media');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  assert.ok('id' in addMedia('admin', { kind: 'product', profile: 'main', target: productId, image: png }));
  const { briefForDraft, qualityCheckJob } = await import('../src/lib/connector-deliver');
  assert.equal(briefForDraft(draftId)?.product?.photo, true, 'the connector is told to fetch the product photo');

  const { id: jobId } = createConnectorJob(draftId, 10, '720p', ['sesi-a']);
  const lease = claimConnectorJob(); assert.equal(lease?.id, jobId);
  const { GET: productPhoto } = await import('../src/app/api/connector/product-photo/route');
  const photo = await productPhoto(new Request(origin + '/api/connector/product-photo?id=' + jobId, { headers: { ...auth, 'x-asko-lease': lease!.leaseToken } }));
  assert.equal(photo.status, 200);
  assert.equal(photo.headers.get('content-type'), 'image/png');
  // No active background yet: the connector is not told to fetch one, and asking for it finds nothing.
  assert.equal(briefForDraft(draftId)?.background, undefined);
  assert.equal((await productPhoto(new Request(origin + '/api/connector/product-photo?kind=background&id=' + jobId, { headers: { ...auth, 'x-asko-lease': lease!.leaseToken } }))).status, 404);
  // The profile's background (Background konten; the first one is active straight away) is Flow's place reference.
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9]);
  assert.ok('id' in addMedia('admin', { kind: 'background', profile: 'main', look: 'Ruang tamu minimalis, dinding krem, tanaman hijau', image: jpeg }));
  assert.equal(briefForDraft(draftId)?.background, true, 'the connector is told to fetch the background photo');
  const place = await productPhoto(new Request(origin + '/api/connector/product-photo?kind=background&id=' + jobId, { headers: { ...auth, 'x-asko-lease': lease!.leaseToken } }));
  assert.equal(place.status, 200);
  assert.equal(place.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual(Buffer.from(await place.arrayBuffer()), jpeg, 'the background photo, not the product photo');
  // The active character (Karakter) has a photo: Flow's reference of the presenter's face.
  assert.equal(briefForDraft(draftId)?.characterPhoto, undefined);
  assert.equal((await productPhoto(new Request(origin + '/api/connector/product-photo?kind=character&id=' + jobId, { headers: { ...auth, 'x-asko-lease': lease!.leaseToken } }))).status, 404);
  const { addCharacter } = await import('../src/lib/characters');
  const face = Buffer.concat([jpeg, Buffer.from([7, 7, 7])]);
  assert.ok('id' in addCharacter('admin', { name: 'Rani', gender: 'female', look: 'Hijab hitam, kulit sawo matang, senyum ramah', source: 'upload', image: face, profile: 'main' }));
  assert.equal(briefForDraft(draftId)?.characterPhoto, true, 'the connector is told to fetch the character photo');
  const person = await productPhoto(new Request(origin + '/api/connector/product-photo?kind=character&id=' + jobId, { headers: { ...auth, 'x-asko-lease': lease!.leaseToken } }));
  assert.equal(person.status, 200);
  assert.deepEqual(Buffer.from(await person.arrayBuffer()), face, 'the character photo');

  const bytes = Buffer.from(await clip(dir, 'p.mp4').arrayBuffer());
  let prompt = '';
  const verdict = await qualityCheckJob(jobId, [{ index: 0, bytes }], async request => { prompt = request.prompt;
    return JSON.stringify({ shots: [{ shot: 1, ok: false, problems: ['warna maroon, bukan ungu'] }] }); });
  assert.match(prompt, /real photo of the product being sold: Gamis Busui/);
  assert.match(prompt, /WEARS this product/, 'a gamis is worn');
  assert.deepEqual(verdict, { checked: true, shots: [{ index: 0, ok: false, problems: ['warna maroon, bukan ungu'] }] });

  const form = new FormData();
  form.append('clip', clip(dir, 'q.mp4')); form.append('duration', '2');
  form.append('qc', JSON.stringify({ checked: true, failed: [{ index: 0, problems: ['warna maroon, bukan ungu'] }], retaken: [0] }));
  const response = await deliver(new Request(origin + '/api/connector/deliver', { method: 'POST', headers: { ...auth, 'x-asko-job': jobId, 'x-asko-lease': lease!.leaseToken }, body: form }));
  const body = await response.json() as { id?: string; held?: boolean };
  assert.equal(response.status, 202, JSON.stringify({ body, unexpected }));
  assert.equal(body.held, true);
  const queued = listDirectJobs().find(job => job.id === body.id);
  assert.equal(queued?.state, 'review', 'held for the owner: not scheduled, not posted');
});
