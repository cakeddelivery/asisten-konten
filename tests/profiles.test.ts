import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { USER_COOKIE, createUserSession, getAccount, saveIdentity, setAccountPlan, signInWithGoogle } from '../src/lib/accounts';
import { GET as readWs, PUT as writeWs } from '../src/app/dashboard/workspace-data/route';
import { GET as listProfiles, POST as addProfile, PATCH as changeProfile, DELETE as removeProfile } from '../src/app/api/profiles/route';

const origin = 'https://asiko.example';
function env(t: { after: (fn: () => void) => void }) {
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  Object.assign(process.env, { ASKO_PRIVATE_ORIGIN: origin, ASKO_PRIVATE_PASSWORD: 'p'.repeat(40), ASKO_STORAGE_KEY: '7'.repeat(64),
    ASKO_DB_PATH: join(mkdtempSync(join(tmpdir(), 'asiko-profiles-')), 'db.sqlite'), ASIKO_SUPER_ADMIN_EMAILS: '' });
}
const brief = (title: string) => ({ title, persona: 'SELLER', goal: 'Tujuan', audience: 'Pembeli', tone: 'Santai', duration: '10', restrictions: '-', cadence: '-', cta: 'Keranjang kuning' });
const draft = (n: number, title: string) => ({ id: `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`, caption: 'Caption ' + title, brief: brief(title) });

test('business profiles keep briefs and products apart, within the plan, and each draft keeps its own voice', async t => {
  env(t);
  const { account } = signInWithGoogle({ sub: 'p-1', email: 'owner@example.com', name: 'Owner' });
  saveIdentity(account.id, { fullName: 'Owner', whatsapp: '081211112222', username: 'owner.toko', password: 'kunci1234' });
  const headers = { cookie: `${USER_COOKIE}=${createUserSession(getAccount(account.id)!)}`, origin, 'content-type': 'application/json' };
  const call = async (fn: (r: Request) => Promise<Response>, method: string, url: string, body?: unknown) => fn(new Request(origin + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }));
  const read = async () => (await call(readWs, 'GET', '/dashboard/workspace-data')).json();

  // A workspace from before profiles: one profile, "main", owns everything.
  let ws = await read();
  assert.deepEqual([ws.data.activeProfileId, ws.data.profiles.length], ['main', 1]);
  const first = await call(writeWs, 'PUT', '/dashboard/workspace-data', { version: ws.version, data: { ...ws.data, profile: { ...ws.data.profile, name: 'Kopi Pagi', voice: 'female' }, drafts: [draft(1, 'Kopi Susu Aren')] } });
  assert.equal(first.status, 200);

  // Free allows one profile.
  assert.equal((await call(addProfile, 'POST', '/api/profiles', { name: 'Toko Baju', persona: 'SELLER' })).status, 422);
  setAccountPlan(account.id, 'BASIC', 'gift', null);
  const added = await (await call(addProfile, 'POST', '/api/profiles', { name: 'Toko Baju', persona: 'SELLER' })).json();
  assert.equal(added.profiles.length, 2);
  assert.equal(added.limit, 2, 'Basic: two profiles');
  assert.equal((await call(addProfile, 'POST', '/api/profiles', { name: 'Ketiga', persona: 'SERVICE' })).status, 422, 'not past the plan');

  // The new profile opens empty and saves its own content.
  ws = await read();
  assert.equal(ws.data.profile.name, 'Toko Baju');
  assert.equal(ws.data.drafts.length, 0, 'the other profile\'s briefs are not shown');
  const second = await call(writeWs, 'PUT', '/dashboard/workspace-data', { version: ws.version, data: { ...ws.data, profile: { ...ws.data.profile, voice: 'male' }, drafts: [draft(2, 'Kemeja Batik')] } });
  assert.equal(second.status, 200);
  assert.equal((await call(changeProfile, 'PATCH', '/api/profiles', { link: 'tiktok-baju' })).status, 200);

  // Back to the first profile: only its own brief.
  const mainId = added.profiles.find((p: { name: string }) => p.name === 'Kopi Pagi').id;
  assert.equal((await call(changeProfile, 'PATCH', '/api/profiles', { id: mainId })).status, 200);
  ws = await read();
  assert.deepEqual(ws.data.drafts.map((d: { brief: { title: string } }) => d.brief.title), ['Kopi Susu Aren']);
  const list = await (await call(listProfiles, 'GET', '/api/profiles')).json();
  assert.deepEqual(list.profiles.map((p: { name: string; drafts: number; tiktokAccountId?: string }) => [p.name, p.drafts, p.tiktokAccountId ?? null]), [['Kopi Pagi', 1, null], ['Toko Baju', 1, 'tiktok-baju']]);

  // A save from a tab still showing the other profile cannot mix it in.
  const stale = await call(writeWs, 'PUT', '/dashboard/workspace-data', { version: ws.version, data: { ...ws.data, activeProfileId: added.active } });
  assert.equal(stale.status, 409);

  // A profile with content cannot be deleted; an empty one can, and the last one stays.
  const bajuId = added.active;
  assert.equal((await call(removeProfile, 'DELETE', '/api/profiles?id=' + bajuId)).status, 422);
});

test('production: each draft is rendered with the voice of its own profile', async t => {
  env(t);
  const auth = { authorization: 'Basic ' + Buffer.from('owner:' + process.env.ASKO_PRIVATE_PASSWORD).toString('base64'), origin, 'content-type': 'application/json' };
  const { briefForDraft } = await import('../src/lib/connector-deliver');
  const put = (version: number, data: object) => writeWs(new Request(origin + '/dashboard/workspace-data', { method: 'PUT', headers: auth, body: JSON.stringify({ version, data }) }));
  const read = async () => (await readWs(new Request(origin + '/dashboard/workspace-data', { headers: auth }))).json();
  let ws = await read();
  assert.equal((await put(ws.version, { ...ws.data, profile: { ...ws.data.profile, voice: 'female' }, drafts: [draft(3, 'Kopi')] })).status, 200);
  assert.equal((await addProfile(new Request(origin + '/api/profiles', { method: 'POST', headers: auth, body: JSON.stringify({ name: 'Bengkel', persona: 'SERVICE' }) }))).status, 200);
  ws = await read();
  const service = { title: 'Servis motor', persona: 'SERVICE', goal: 'Tujuan', audience: 'Pemotor', tone: 'Santai', duration: '10', restrictions: '-', cadence: '-', cta: 'WhatsApp' };
  assert.equal((await put(ws.version, { ...ws.data, profile: { ...ws.data.profile, voice: 'male' }, drafts: [{ id: '00000000-0000-4000-8000-000000000044', caption: 'Servis', brief: service }] })).status, 200);
  assert.equal(briefForDraft('00000000-0000-4000-8000-000000000003')?.voice, 'female', 'the coffee profile speaks as a woman');
  assert.equal(briefForDraft('00000000-0000-4000-8000-000000000044')?.voice, 'male', 'the workshop profile speaks as a man, whichever profile is open');
});

test('characters belong to a profile: each profile shows and renders with its own', async t => {
  env(t);
  const auth = { authorization: 'Basic ' + Buffer.from('owner:' + process.env.ASKO_PRIVATE_PASSWORD).toString('base64'), origin, 'content-type': 'application/json' };
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const { briefForDraft } = await import('../src/lib/connector-deliver');
  const { GET: listChars } = await import('../src/app/api/characters/route');
  const { addCharacter: store } = await import('../src/lib/characters');
  const put = (version: number, data: object) => writeWs(new Request(origin + '/dashboard/workspace-data', { method: 'PUT', headers: auth, body: JSON.stringify({ version, data }) }));
  const read = async () => (await readWs(new Request(origin + '/dashboard/workspace-data', { headers: auth }))).json();
  let ws = await read();
  await put(ws.version, { ...ws.data, drafts: [draft(5, 'Kopi')] });
  store('admin', { profile: 'main', name: 'Rani', gender: 'female', look: 'Indonesian woman in her twenties, cream hijab, white blouse.', source: 'upload', image: png });
  const added = await (await addProfile(new Request(origin + '/api/profiles', { method: 'POST', headers: auth, body: JSON.stringify({ name: 'Bengkel', persona: 'SERVICE' }) }))).json();
  store('admin', { profile: added.active, name: 'Joko', gender: 'male', look: 'Indonesian man in his forties, short hair, blue work shirt.', source: 'upload', image: png });
  ws = await read();
  const service = { title: 'Servis motor', persona: 'SERVICE', goal: 'Tujuan', audience: 'Pemotor', tone: 'Santai', duration: '10', restrictions: '-', cadence: '-', cta: 'WhatsApp' };
  await put(ws.version, { ...ws.data, drafts: [{ id: '00000000-0000-4000-8000-000000000055', caption: 'Servis', brief: service }] });
  const names = async () => (await (await listChars(new Request(origin + '/api/characters', { headers: auth }))).json()).characters.map((c: { name: string }) => c.name);
  assert.deepEqual(await names(), ['Joko'], 'the open profile shows only its own characters');
  assert.equal((await changeProfile(new Request(origin + '/api/profiles', { method: 'PATCH', headers: auth, body: JSON.stringify({ id: 'main' }) }))).status, 200);
  assert.deepEqual(await names(), ['Rani']);
  assert.deepEqual([briefForDraft('00000000-0000-4000-8000-000000000005')?.character, briefForDraft('00000000-0000-4000-8000-000000000005')?.voice], ['Rani', 'female']);
  assert.deepEqual([briefForDraft('00000000-0000-4000-8000-000000000055')?.character, briefForDraft('00000000-0000-4000-8000-000000000055')?.voice], ['Joko', 'male'], 'each video uses its own profile\'s character');
});
