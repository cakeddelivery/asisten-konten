import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { USER_COOKIE, createUserSession, getAccount, saveIdentity, setAccountPlan, signInWithGoogle } from '../src/lib/accounts';
import { connectGemini, defaultModels, geminiStatus, parseJsonLoose, spaceOf } from '../src/lib/gemini';
import { GET as aiStatus, PUT as aiConnect, PATCH as aiModels } from '../src/app/api/account/ai/route';
import { POST as caption } from '../src/app/api/production/caption/route';
import { POST as ideas } from '../src/app/api/ai/ideas/route';
import { GET as listCharacters, POST as addCharacter, PATCH as changeCharacter } from '../src/app/api/characters/route';
import { GET as characterImage } from '../src/app/api/characters/[id]/image/route';
import { GET as photos, POST as makePhoto } from '../src/app/api/agents/photos/route';
import { buildScenes } from '../connector/flow-prompt.mjs';

const origin = 'https://asiko.example';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const keyA = 'AIzaSy' + 'A'.repeat(33), keyB = 'AIzaSy' + 'B'.repeat(33), bad = 'AIzaSy' + 'X'.repeat(33), disabled = 'AIzaSy' + 'D'.repeat(33);
// Google's newer key formats can contain dots; Asiko must not reject them itself.
const dotted = 'AQ.Ab8RN6' + 'k'.repeat(40);

// A stand-in for Google's Gemini API: it records which key and model every call used.
type Call = { url: string; key: string | null; body: Record<string, unknown> | undefined };
function fakeGemini(t: { after: (fn: () => void) => void }, answer: (call: Call) => unknown) {
  const calls: Call[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (!url.startsWith('https://generativelanguage.googleapis.com/')) return real(input, init);
    const call = { url, key: new Headers(init?.headers).get('x-goog-api-key'), body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    if (call.key === bad) return Response.json({ error: { status: 'INVALID_ARGUMENT', message: 'API key not valid. Please pass a valid API key.', details: [{ reason: 'API_KEY_INVALID' }] } }, { status: 400 });
    if (call.key === disabled) return Response.json({ error: { status: 'PERMISSION_DENIED', message: 'Generative Language API has not been used in project 123 before or it is disabled.', details: [{ reason: 'SERVICE_DISABLED' }] } }, { status: 403 });
    if (url.includes('/models?')) return Response.json({ models: [
      { name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-3-pro-preview', displayName: 'Gemini 3 Pro', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-flash-lite', displayName: 'Gemini 2.5 Flash-Lite', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-flash-image', displayName: 'Nano Banana', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-embedding-001', supportedGenerationMethods: ['embedContent'] },
      { name: 'models/gemini-2.5-flash-preview-tts', supportedGenerationMethods: ['generateContent'] },
    ] });
    return Response.json(answer(call));
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = real; });
  return calls;
}
const text = (value: string, extra: object = {}) => ({ candidates: [{ content: { parts: [{ text: value }] }, ...extra }] });

function env(t: { after: (fn: () => void) => void }) {
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  const db = join(mkdtempSync(join(tmpdir(), 'asiko-gemini-')), 'db.sqlite');
  Object.assign(process.env, { ASKO_PRIVATE_ORIGIN: origin, ASKO_PRIVATE_PASSWORD: 'p'.repeat(40), ASKO_STORAGE_KEY: '3'.repeat(64), ASKO_DB_PATH: db,
    ASIKO_SUPER_ADMIN_EMAILS: 'boss@example.com', ASKO_AI_API_KEY: '' });
  return db;
}
function person(sub: string, email: string, username: string) {
  const { account } = signInWithGoogle({ sub, email, name: username });
  saveIdentity(account.id, { fullName: username, whatsapp: '081211112222', username, password: 'kunci1234' });
  const fresh = getAccount(account.id)!;
  return { account: fresh, headers: { cookie: `${USER_COOKIE}=${createUserSession(fresh)}`, origin, 'content-type': 'application/json' } };
}
const json = (url: string, method: string, headers: Record<string, string>, body?: unknown) => new Request(origin + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });

test('models are read from the key, strongest first, with Flash as the safe starting model', () => {
  assert.deepEqual(defaultModels({ text: [{ id: 'gemini-3-pro-preview', label: '' }, { id: 'gemini-2.5-flash', label: '' }], image: [{ id: 'gemini-2.5-flash-image', label: '' }] }),
    { text: 'gemini-2.5-flash', image: 'gemini-2.5-flash-image' });
  assert.deepEqual(parseJsonLoose('Ini dia:\n```json\n{"ideas":[1]}\n```'), { ideas: [1] });
  assert.equal(parseJsonLoose('tidak ada json'), undefined);
});

test('each account connects its OWN key: verified with Google, stored encrypted, never returned', async t => {
  const db = env(t);
  const calls = fakeGemini(t, () => text('{}'));
  const a = person('g-a', 'a@example.com', 'akun.a');
  const otherPerson = person('g-b', 'b@example.com', 'akun.b');
  const fresh = person('g-b2', 'b2@example.com', 'akun.b2');
  const other0 = () => fresh;
  const refused = await aiConnect(json('/api/account/ai', 'PUT', a.headers, { key: bad }));
  assert.equal(refused.status, 400);
  const refusal = await refused.json();
  assert.equal(refusal.code, 'invalid_key');
  assert.match(refusal.detail, /API key not valid/, 'Google\'s own reason is shown');
  assert.equal((await (await aiConnect(json('/api/account/ai', 'PUT', a.headers, { key: 'abc def' }))).json()).code, 'key_format', 'a broken paste is caught before Google');
  assert.equal((await (await aiConnect(json('/api/account/ai', 'PUT', a.headers, { key: disabled }))).json()).code, 'api_disabled');
  const response = await aiConnect(json('/api/account/ai', 'PUT', a.headers, { key: keyA }));
  assert.equal(response.status, 200);
  const status = await response.json();
  assert.deepEqual([status.connected, status.hint, status.textModel, status.imageModel], [true, 'AAAA', 'gemini-2.5-flash', 'gemini-2.5-flash-image']);
  assert.ok(!JSON.stringify(status).includes(keyA), 'the key never goes back to the browser');
  const raw = new DatabaseSync(db);
  const stored = raw.prepare('SELECT payload FROM ai_key').get() as { payload: Uint8Array };
  raw.close();
  assert.ok(!Buffer.from(stored.payload).includes(Buffer.from(keyA)), 'stored encrypted');
  const listed = await (await aiStatus(json('/api/account/ai?models=1', 'GET', a.headers))).json();
  assert.deepEqual(listed.models.text.map((m: { id: string }) => m.id), ['gemini-3-pro-preview', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'], 'no embedding or speech models, strongest first');
  assert.equal((await aiModels(json('/api/account/ai', 'PATCH', a.headers, { textModel: 'gemini-3-pro-preview' }))).status, 200);
  assert.equal(geminiStatus(spaceOf(a.account)).connected && (geminiStatus(spaceOf(a.account)) as { textModel: string }).textModel, 'gemini-3-pro-preview');
  assert.equal((await aiModels(json('/api/account/ai', 'PATCH', a.headers, { textModel: '../x' }))).status, 422);
  assert.ok(calls.every(call => [keyA, bad, disabled].includes(call.key ?? '')));
  assert.equal((await aiConnect(json('/api/account/ai', 'PUT', other0().headers, { key: dotted }))).status, 200, 'a key with dots reaches Google and connects');
  const other = otherPerson;
  assert.equal((await (await aiStatus(json('/api/account/ai', 'GET', other.headers))).json()).connected, false, 'another account does not get A\'s key');
});

test('Sari writes the caption with the account\'s own Gemini key; without one the template is used', async t => {
  env(t);
  const calls = fakeGemini(t, call => {
    const prompt = JSON.stringify(call.body);
    return text(prompt.includes('naskah lisan')
      ? '{"lines":["Kopi aren ini wangi banget","Gulanya asli dari aren","Pas buat teman kerja","Cek keranjang kuning ya"],"product_notes":"Kopi susu gula aren 250 ml."}'
      : '{"hook":"Pagi kamu butuh ini","body":"Kopi susu gula aren asli, manisnya pas.","cta":"Klik keranjang kuning.","hashtags":["kopisusu","gulaaren","kopipagi"]}');
  });
  const a = person('g-c', 'c@example.com', 'akun.c'), b = person('g-d', 'd@example.com', 'akun.d');
  await connectGemini(spaceOf(a.account), keyA);
  await connectGemini(spaceOf(b.account), keyB);
  const brief = { title: 'Kopi Susu Aren', goal: 'Teman pagi', audience: 'Pekerja kantor', tone: 'Santai', persona: 'SELLER', cta: 'Keranjang kuning',
    product: { name: 'Kopi Susu Aren', knowledge: 'Kopi susu gula aren 250 ml.' } };
  const result = await (await caption(json('/api/production/caption', 'POST', a.headers, brief))).json();
  assert.equal(result.source, 'gemini');
  assert.match(result.caption, /Pagi kamu butuh ini[\s\S]*#kopisusu/);
  assert.equal(result.direction.lines.length, 4);
  const generate = calls.filter(call => call.url.includes(':generateContent'));
  assert.equal(generate.length, 2);
  assert.ok(generate.every(call => call.key === keyA && call.url.includes('/models/gemini-2.5-flash:')), 'A\'s key and model, never B\'s');
  const none = person('g-e', 'e@example.com', 'akun.e');
  const plain = await (await caption(json('/api/production/caption', 'POST', none.headers, brief))).json();
  assert.equal(plain.source, 'template');
  assert.ok(plain.caption.includes('Kopi Susu Aren'));
});

test('Raka searches Google through Gemini and returns ideas with their sources', async t => {
  env(t);
  const calls = fakeGemini(t, () => text('Berikut idenya:\n```json\n{"ideas":[{"title":"Kopi untuk Harbolnas 12.12","goal":"Stok kopi murah","audience":"Pekerja","hook":"Siapa yang udah checkout?","why":"Harbolnas 12.12 minggu depan","evergreen":false,"hashtags":["#harbolnas","kopisusu"]},{"title":"","goal":"x","audience":"y"}]}\n```',
    { groundingMetadata: { groundingChunks: [{ web: { uri: 'https://news.example/harbolnas', title: 'Harbolnas 2026' } }, { web: { uri: 'http://insecure.example' } }] } }));
  const a = person('g-f', 'f@example.com', 'akun.f');
  assert.equal((await ideas(json('/api/ai/ideas', 'POST', a.headers, { persona: 'SELLER' }))).status, 409, 'Gemini must be connected first');
  await connectGemini(spaceOf(a.account), keyA);
  const response = await ideas(json('/api/ai/ideas', 'POST', a.headers, { persona: 'SELLER', business: 'Kopi Pagi', topic: 'promo akhir tahun' }));
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.ideas.length, 1, 'an idea without a title is dropped');
  assert.deepEqual(data.ideas[0].hashtags, ['#harbolnas', '#kopisusu']);
  assert.deepEqual(data.sources, [{ title: 'Harbolnas 2026', url: 'https://news.example/harbolnas' }], 'only https sources');
  const request = calls.find(call => call.url.includes(':generateContent'))!;
  assert.deepEqual(request.body?.tools, [{ google_search: {} }], 'Google Search grounding is on');
});

test('Karakter: Pro makes a character with Gemini or from a gallery photo; it is private to the account', async t => {
  env(t);
  fakeGemini(t, call => {
    const body = JSON.stringify(call.body);
    if (body.includes('responseModalities')) return { candidates: [{ content: { parts: [{ text: 'ok' }, { inlineData: { mimeType: 'image/png', data: png.toString('base64') } }] } }] };
    return text('Indonesian woman in her mid twenties with warm brown skin, an oval face, a cream hijab and a white blouse.');
  });
  const free = person('g-g', 'g@example.com', 'akun.g');
  assert.equal((await addCharacter(json('/api/characters', 'POST', free.headers, { mode: 'generate', name: 'Rani', prompt: 'Perempuan 25 tahun berjilbab krem' }))).status, 403, 'Free sees the upgrade offer');
  const pro = person('g-h', 'h@example.com', 'akun.h');
  setAccountPlan(pro.account.id, 'PRO', 'gift', null);
  assert.equal((await addCharacter(json('/api/characters', 'POST', pro.headers, { mode: 'generate', name: 'Rani', prompt: 'Perempuan 25 tahun berjilbab krem' }))).status, 409, 'needs Gemini');
  await connectGemini(spaceOf(pro.account), keyA);
  const made = await addCharacter(json('/api/characters', 'POST', pro.headers, { mode: 'generate', name: 'Rani', gender: 'female', prompt: 'Perempuan 25 tahun berjilbab krem' }));
  assert.equal(made.status, 200);
  const { id, characters } = await made.json();
  assert.equal(characters[0].active, true, 'the first character is used straight away');
  assert.match(characters[0].look, /cream hijab/, 'Gemini read the look from the picture it made');
  const picture = await characterImage(json(`/api/characters/${id}/image`, 'GET', pro.headers), { params: Promise.resolve({ id }) });
  assert.equal(picture.headers.get('content-type'), 'image/png');
  assert.ok(Buffer.from(await picture.arrayBuffer()).equals(png));
  assert.equal((await characterImage(json(`/api/characters/${id}/image`, 'GET', free.headers), { params: Promise.resolve({ id }) })).status, 404, 'other accounts cannot see it');
  const noConsent = await addCharacter(json('/api/characters', 'POST', pro.headers, { mode: 'upload', name: 'Budi', gender: 'male', image: png.toString('base64'), look: 'Pria 30 tahun, rambut pendek, kemeja batik' }));
  assert.equal(noConsent.status, 422);
  const fake = await addCharacter(json('/api/characters', 'POST', pro.headers, { mode: 'upload', consent: true, name: 'Budi', gender: 'male', image: Buffer.from('<svg/>').toString('base64') }));
  assert.equal(fake.status, 422, 'only real pictures');
  const uploaded = await addCharacter(json('/api/characters', 'POST', pro.headers, { mode: 'upload', consent: true, name: 'Budi', gender: 'male', image: 'data:image/png;base64,' + png.toString('base64'), look: 'Pria 30 tahun, rambut pendek, kemeja batik cokelat' }));
  assert.equal(uploaded.status, 200);
  const budi = (await uploaded.json()).id;
  const switched = await (await changeCharacter(json('/api/characters', 'PATCH', pro.headers, { id: budi, active: true }))).json();
  assert.deepEqual(switched.characters.filter((c: { active: boolean }) => c.active).map((c: { name: string }) => c.name), ['Budi'], 'one active character at a time');
  assert.equal((await (await listCharacters(json('/api/characters', 'GET', free.headers))).json()).characters.length, 0);
});

test('the active character\'s look reaches every scene the connector renders', () => {
  const look = 'Indonesian woman in her mid twenties, cream hijab, white blouse';
  const planned = buildScenes({ title: 'Kopi', goal: 'Teman pagi', audience: 'Pekerja', persona: 'SELLER', cta: 'Keranjang kuning', duration: 10 }, { duration: 10, voice: 'female', character: 'Rani', look });
  assert.ok(planned.scenes.length > 0);
  for (const scene of planned.scenes) assert.ok(scene.prompt.includes('exactly as described: ' + look + '.'), 'every clip describes the same person');
  const plain = buildScenes({ title: 'Kopi', goal: 'Teman pagi', audience: 'Pekerja', persona: 'SELLER', cta: 'Keranjang kuning', duration: 10 }, { duration: 10, voice: 'female' });
  assert.ok(plain.scenes.every(scene => !scene.prompt.includes('exactly as described')), 'without a character the built-in cast is used');
});

test('team portraits: only the super admin makes them, with the admin\'s Gemini key; everyone sees them', async t => {
  env(t);
  const calls = fakeGemini(t, () => ({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: png.toString('base64') } }] } }] }));
  const boss = person('g-i', 'boss@example.com', 'boss');
  const user = person('g-j', 'j@example.com', 'akun.j');
  assert.equal((await makePhoto(json('/api/agents/photos', 'POST', user.headers, { name: 'Sari' }))).status, 403);
  await connectGemini(spaceOf(boss.account), keyB);
  const made = await makePhoto(json('/api/agents/photos', 'POST', boss.headers, { name: 'Sari' }));
  assert.equal(made.status, 200);
  const request = calls.find(call => call.url.includes(':generateContent'))!;
  assert.equal(request.key, keyB);
  assert.match(JSON.stringify(request.body), /Indonesian woman[^"]*hijab/);
  const times = await (await photos(json('/api/agents/photos', 'GET', user.headers))).json();
  assert.ok(times.Sari > 0);
  assert.equal((await photos(json('/api/agents/photos?name=Sari', 'GET', user.headers))).headers.get('content-type'), 'image/png');
  assert.equal((await photos(json('/api/agents/photos?name=Raka', 'GET', user.headers))).status, 404);
});

test('production: the super admin\'s active character sets the voice and look the connector receives', async t => {
  env(t);
  const { PUT } = await import('../src/app/dashboard/workspace-data/route');
  const { briefForDraft } = await import('../src/lib/connector-deliver');
  const { addCharacter: store } = await import('../src/lib/characters');
  const auth = { authorization: 'Basic ' + Buffer.from('owner:' + process.env.ASKO_PRIVATE_PASSWORD).toString('base64'), origin, 'content-type': 'application/json' };
  const draftId = '77777777-7777-4777-8777-777777777777';
  const saved = await PUT(new Request(origin + '/dashboard/workspace-data', { method: 'PUT', headers: auth, body: JSON.stringify({ version: 0, data: {
    profile: { name: 'Studio', persona: 'SELLER', category: 'Kuliner', address: '', hours: '', voice: 'female' },
    drafts: [{ id: draftId, caption: 'Caption', scheduledAt: new Date(Date.now() + 3_600_000).toISOString(),
      brief: { title: 'Kopi', persona: 'SELLER', goal: 'Teman pagi', audience: 'Pekerja', tone: 'Ramah', duration: '10', restrictions: '-', cadence: '-', cta: 'Keranjang kuning' } }] } }) }));
  assert.equal(saved.status, 200);
  assert.equal(briefForDraft(draftId)?.voice, 'female');
  store('admin', { name: 'Joko', gender: 'male', look: 'Indonesian man in his early forties, short hair, brown batik shirt', source: 'upload', image: png });
  const brief = briefForDraft(draftId) as Record<string, unknown>;
  assert.deepEqual([brief.voice, brief.character, brief.characterLook], ['male', 'Joko', 'Indonesian man in his early forties, short hair, brown batik shirt']);
});

test('browser mode: when Google refuses the server region, the key is used from the browser instead', async t => {
  env(t);
  const calls = fakeGemini(t, () => text('{}'));
  const { GET: keyRoute } = await import('../src/app/api/account/ai/key/route');
  const located = 'AIzaSy' + 'L'.repeat(33);
  // Google answers this key with a location refusal, like it does for an unsupported VPS region.
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => new Headers(init?.headers).get('x-goog-api-key') === located
    ? Response.json({ error: { status: 'FAILED_PRECONDITION', message: 'User location is not supported for the API use.' } }, { status: 400 })
    : real(input, init)) as typeof fetch;
  t.after(() => { globalThis.fetch = real; });
  const pro = person('g-k', 'k@example.com', 'akun.k');
  setAccountPlan(pro.account.id, 'PRO', 'gift', null);
  const refused = await (await aiConnect(json('/api/account/ai', 'PUT', pro.headers, { key: located }))).json();
  assert.equal(refused.code, 'location', 'the dashboard learns it must check the key itself');
  // The browser checked the key with Google and sends the models it found; the server stores it without calling Google.
  const before = calls.length;
  const saved = await (await aiConnect(json('/api/account/ai', 'PUT', pro.headers, { key: located, browser: { textModel: 'gemini-2.5-flash', imageModel: 'gemini-2.5-flash-image' } }))).json();
  assert.deepEqual([saved.connected, saved.mode, saved.textModel], [true, 'browser', 'gemini-2.5-flash']);
  assert.equal(calls.length, before, 'no server call to Google in browser mode');
  // The account's own browser may read its key; a cross-site request may not.
  assert.equal((await (await keyRoute(json('/api/account/ai/key', 'GET', { ...pro.headers, 'sec-fetch-site': 'same-origin' }))).json()).key, located);
  assert.equal((await keyRoute(json('/api/account/ai/key', 'GET', { ...pro.headers, 'sec-fetch-site': 'cross-site' }))).status, 403);
  const other = person('g-l', 'l@example.com', 'akun.l');
  assert.equal((await keyRoute(json('/api/account/ai/key', 'GET', other.headers))).status, 409, 'nobody else gets it');
  // Every Gemini feature tells the dashboard to do the call itself.
  const brief = { title: 'Kopi', goal: 'Teman pagi', audience: 'Pekerja', tone: 'Santai', persona: 'SELLER', cta: 'Keranjang kuning' };
  const copy = await (await caption(json('/api/production/caption', 'POST', pro.headers, brief))).json();
  assert.deepEqual([copy.code, copy.source], ['browser', 'template']);
  assert.equal((await (await ideas(json('/api/ai/ideas', 'POST', pro.headers, { persona: 'SELLER' }))).json()).code, 'browser');
  assert.equal((await (await addCharacter(json('/api/characters', 'POST', pro.headers, { mode: 'generate', name: 'Rani', prompt: 'Perempuan 25 tahun berjilbab krem' }))).json()).code, 'browser');
  // The portrait the browser made is stored as a Gemini character.
  const generated = await addCharacter(json('/api/characters', 'POST', pro.headers, { mode: 'generated', name: 'Rani', gender: 'female', prompt: 'Perempuan 25 tahun berjilbab krem', image: png.toString('base64'), look: 'Indonesian woman in her mid twenties, cream hijab, white blouse.' }));
  assert.equal(generated.status, 200);
  assert.equal((await generated.json()).characters[0].source, 'gemini');
});

test('a server that is refused for its region switches the account to browser mode by itself', async t => {
  env(t);
  fakeGemini(t, call => call.url.includes(':generateContent') ? { __status: 400 } : text('{}'));
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => String(input).includes(':generateContent')
    ? Response.json({ error: { status: 'FAILED_PRECONDITION', message: 'User location is not supported for the API use.' } }, { status: 400 })
    : real(input, init)) as typeof fetch;
  t.after(() => { globalThis.fetch = real; });
  const a = person('g-m', 'm@example.com', 'akun.m');
  await connectGemini(spaceOf(a.account), keyA);
  const response = await ideas(json('/api/ai/ideas', 'POST', a.headers, { persona: 'SELLER' }));
  assert.equal((await response.json()).code, 'location');
  assert.equal((geminiStatus(spaceOf(a.account)) as { mode: string }).mode, 'browser', 'the next call goes through the browser');
});

test('an account in browser mode moves back to the server once Gemini answers from there (a relay, or Google changed its mind)', async t => {
  env(t);
  let refuse = true;
  fakeGemini(t, () => text('ok'));
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => refuse && String(input).includes(':generateContent')
    ? Response.json({ error: { status: 'FAILED_PRECONDITION', message: 'User location is not supported for the API use.' } }, { status: 400 })
    : real(input, init)) as typeof fetch;
  t.after(() => { globalThis.fetch = real; });
  const { POST: check } = await import('../src/app/api/account/ai/route');
  const a = person('g-r', 'r@example.com', 'akun.r');
  setAccountPlan(a.account.id, 'PRO', 'gift', null);
  await aiConnect(json('/api/account/ai', 'PUT', a.headers, { key: keyA, browser: { textModel: 'gemini-2.5-flash', imageModel: '' } }));
  const still = await (await check(json('/api/account/ai', 'POST', a.headers, { action: 'server_check' }))).json();
  assert.deepEqual([still.serverCheck, still.mode], ['location', 'browser']);
  refuse = false;
  const back = await (await check(json('/api/account/ai', 'POST', a.headers, { action: 'server_check' }))).json();
  assert.deepEqual([back.serverCheck, back.mode], ['server', 'server']);
});
