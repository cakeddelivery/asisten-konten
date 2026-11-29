import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { USER_COOKIE, createUserSession, getAccount, saveIdentity, signInWithGoogle } from '../src/lib/accounts';
import { GET as list, POST as add, PATCH as change, DELETE as remove } from '../src/app/api/media/route';
import { GET as image } from '../src/app/api/media/[id]/route';
import { GeminiError, generateImage } from '../src/lib/gemini-core';
import { buildScenes } from '../connector/flow-prompt.mjs';

const origin = 'https://asiko.example';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64').toString('base64');
const productId = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f';
function env(t: { after: (fn: () => void) => void }) {
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  Object.assign(process.env, { ASKO_PRIVATE_ORIGIN: origin, ASKO_PRIVATE_PASSWORD: 'p'.repeat(40), ASKO_STORAGE_KEY: '8'.repeat(64),
    ASKO_DB_PATH: join(mkdtempSync(join(tmpdir(), 'asiko-media-')), 'db.sqlite'), ASIKO_SUPER_ADMIN_EMAILS: '' });
}
function person(sub: string, username: string) {
  const { account } = signInWithGoogle({ sub, email: username + '@example.com', name: username });
  saveIdentity(account.id, { fullName: username, whatsapp: '081211112222', username, password: 'kunci1234' });
  return { cookie: `${USER_COOKIE}=${createUserSession(getAccount(account.id)!)}`, origin, 'content-type': 'application/json' };
}
const req = (headers: Record<string, string>, method: string, url: string, body?: unknown) => new Request(origin + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });

test('product photos live on the server: up to 15 per product, the first is the cover, private to the account', async t => {
  env(t);
  const a = person('m-1', 'akun.a'), b = person('m-2', 'akun.b');
  for (let i = 0; i < 15; i++) assert.equal((await add(req(a, 'POST', '/api/media', { kind: 'product', product: productId, name: `foto-${i}.png`, image: png }))).status, 200);
  const full = await add(req(a, 'POST', '/api/media', { kind: 'product', product: productId, image: png }));
  assert.equal(full.status, 422);
  assert.match((await full.json()).message, /15 foto/);
  const photos = (await (await list(req(a, 'GET', '/api/media?product=' + productId))).json()).photos;
  assert.equal(photos.length, 15);
  const covers = (await (await list(req(a, 'GET', '/api/media?covers=1'))).json()).covers;
  assert.equal(covers[productId], photos[0].id, 'the first photo is the cover');
  const picture = await image(req(a, 'GET', '/api/media/' + photos[0].id), { params: Promise.resolve({ id: photos[0].id }) });
  assert.equal(picture.headers.get('content-type'), 'image/png');
  assert.equal((await image(req(b, 'GET', '/api/media/' + photos[0].id), { params: Promise.resolve({ id: photos[0].id }) })).status, 404, 'another account cannot open it');
  assert.equal((await remove(req(b, 'DELETE', '/api/media?id=' + photos[0].id))).status, 404);
  assert.equal((await remove(req(a, 'DELETE', '/api/media?id=' + photos[0].id))).status, 200);
  assert.equal((await add(req(a, 'POST', '/api/media', { kind: 'product', product: productId, image: Buffer.from('<svg/>').toString('base64') }))).status, 422, 'only real pictures');
});

test('Background konten: per profile, the active background with a look sets where videos are filmed', async t => {
  env(t);
  const auth = { authorization: 'Basic ' + Buffer.from('owner:' + process.env.ASKO_PRIVATE_PASSWORD).toString('base64'), origin, 'content-type': 'application/json' };
  const short = await add(req(auth, 'POST', '/api/media', { kind: 'background', name: 'Tanpa gambaran', image: png }));
  assert.equal(short.status, 200, 'saved even without a look');
  const look = 'A small coffee shop with red brick walls, warm yellow lights and wooden tables.';
  const saved = await (await add(req(auth, 'POST', '/api/media', { kind: 'background', name: 'Kedai', look, image: png }))).json();
  const kedai = saved.backgrounds.find((b: { name: string }) => b.name === 'Kedai');
  assert.equal(saved.backgrounds.filter((b: { active: boolean }) => b.active).length, 1, 'the first one is active straight away');
  await change(req(auth, 'PATCH', '/api/media', { id: kedai.id, active: true }));
  const { PUT } = await import('../src/app/dashboard/workspace-data/route');
  const { briefForDraft } = await import('../src/lib/connector-deliver');
  const draftId = '00000000-0000-4000-8000-000000000066';
  assert.equal((await PUT(req(auth, 'PUT', '/dashboard/workspace-data', { version: 0, data: { profile: { name: 'Kopi', persona: 'SELLER', category: 'Kuliner', address: '', hours: '' },
    drafts: [{ id: draftId, caption: 'Caption', brief: { title: 'Kopi', persona: 'SELLER', goal: 'Teman pagi', audience: 'Pekerja', tone: 'Santai', duration: '10', restrictions: '-', cadence: '-', cta: 'Keranjang kuning' } }] } }))).status, 200);
  const brief = briefForDraft(draftId) as Record<string, unknown>;
  assert.equal(brief.settingLook, look);
  const scenes = buildScenes({ title: 'Kopi', goal: 'Teman pagi', audience: 'Pekerja', persona: 'SELLER', cta: 'Keranjang kuning', duration: 10 }, { duration: 10, voice: 'female', setting: look }).scenes;
  assert.ok(scenes.every(scene => scene.prompt.includes('Location: ' + look)), 'every scene is filmed in the chosen place');
});

test('a quota refusal on an image model says billing is needed, not that a quota ran out', async t => {
  const real = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({ error: { status: 'RESOURCE_EXHAUSTED', message: 'You exceeded your current quota. limit: 0' } }, { status: 429 })) as typeof fetch;
  t.after(() => { globalThis.fetch = real; });
  await assert.rejects(generateImage('AIzaSy' + 'Q'.repeat(33), 'gemini-3.1-flash-image', { prompt: 'x' }), (error: GeminiError) => error.code === 'image_paid');
});
