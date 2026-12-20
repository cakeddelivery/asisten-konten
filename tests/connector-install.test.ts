import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

function setup(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'asiko-install-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  const origin = 'https://asiko.example';
  Object.assign(process.env, { ASKO_PRIVATE_ORIGIN: origin, ASKO_DB_PATH: join(dir, 'db.sqlite'), ASKO_STORAGE_KEY: '6'.repeat(64),
    ASKO_PRIVATE_PASSWORD: 'install-password-that-is-long-enough-123' });
  const owner = { authorization: 'Basic ' + Buffer.from('owner:' + process.env.ASKO_PRIVATE_PASSWORD).toString('base64') };
  return { dir, origin, owner };
}

async function connectTikTokAs(t: { mock: { method: (target: typeof globalThis, name: 'fetch', implementation: typeof fetch) => unknown } }, origin: string, openId: string) {
  Object.assign(process.env, { TIKTOK_DIRECT_POST: 'true', TIKTOK_CLIENT_KEY: 'k', TIKTOK_CLIENT_SECRET: 's', TIKTOK_REDIRECT_URI: origin + '/api/integrations/tiktok/callback' });
  t.mock.method(globalThis, 'fetch', (async (input: URL | Request | string) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith('/oauth/token/')) return Response.json({ open_id: openId, access_token: 'a', refresh_token: 'r', expires_in: 86400, refresh_expires_in: 31_536_000, scope: 'user.info.basic,video.upload,video.publish' });
    if (url.includes('/user/info/')) return Response.json({ data: { user: { open_id: openId, display_name: 'Riwa', username: 'riwa' } } });
    throw new TypeError('fetch failed');
  }) as unknown as typeof fetch);
  const { connectTikTok, tiktokConfig } = await import('../src/lib/tiktok');
  await connectTikTok('code', tiktokConfig()!);
}

test('the installer carries its own connector token, and that token works for the connector routes only', async t => {
  const { origin, owner } = setup(t);
  const { GET: link, POST: installer } = await import('../src/app/api/connector/installer/route');
  const { POST: jobs } = await import('../src/app/api/connector/jobs/route');
  const { GET: status } = await import('../src/app/api/flow/status/route');

  const windows = origin + '/api/connector/installer?file=windows';
  assert.equal((await link()).status, 405, 'opening a link never makes a token');
  assert.equal((await installer(new Request(windows, { method: 'POST', headers: { origin } }))).status, 401, 'only the owner or a super admin gets an installer');
  assert.equal((await installer(new Request(windows, { method: 'POST', headers: owner }))).status, 403, 'only from the dashboard');
  const response = await installer(new Request(windows, { method: 'POST', headers: { ...owner, origin } }));
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-disposition') ?? '', /Pasang-Asiko-Connector\.cmd/);
  const script = await response.text();
  assert.ok(script.startsWith('@echo off\r\n'), 'cmd.exe needs CRLF line endings');
  assert.equal(/[^\r]\n/.test(script), false, 'every line ends with CRLF');
  assert.equal(/[^\x09\x0a\x0d\x20-\x7e]/.test(script), false, 'plain ASCII, so PowerShell 5 reads it the same everywhere');
  assert.equal(script.split('#ASIKO-PS#').length, 2, 'the PowerShell marker appears exactly once');
  assert.ok(script.includes(`$server = '${origin}'`));
  assert.ok(script.includes('asiko-connector'), 'registers the link the dashboard button opens');
  assert.equal(script.includes(process.env.ASKO_PRIVATE_PASSWORD!), false, 'the owner password never goes into the file');
  const token = /\$token = '([^']+)'/.exec(script)?.[1];
  assert.ok(token?.startsWith('asikoc_'));

  const bearer = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };
  const claim = await jobs(new Request(origin + '/api/connector/jobs', { method: 'POST', headers: bearer, body: JSON.stringify({ action: 'claim' }) }));
  assert.equal(claim.status, 200);
  assert.equal((await claim.json()).code, 'no_job');
  const wrong = await jobs(new Request(origin + '/api/connector/jobs', { method: 'POST', headers: { ...bearer, authorization: 'Bearer asikoc_wrong-token-value-123456' }, body: JSON.stringify({ action: 'claim' }) }));
  assert.equal(wrong.status, 401);
  assert.equal((await status(new Request(origin + '/api/flow/status', { headers: bearer }))).status, 401, 'the token does not open the dashboard');

  // The connector reads the token from worker.json and sends it as a bearer token.
  const { readWorkerSettings, createWorker } = await import('../connector/connector-worker.mjs');
  const file = join(process.env.ASKO_DB_PATH!, '..', 'worker.json');
  writeFileSync(file, JSON.stringify({ server: origin, token }));
  const settings = await readWorkerSettings(file);
  assert.equal(settings.password, token);
  t.mock.method(globalThis, 'fetch', (async (input: string, init?: RequestInit) => jobs(new Request(String(input), { method: init?.method, headers: new Headers(init?.headers), body: init?.body }))) as unknown as typeof fetch);
  const worker = createWorker({ pickProfile: () => undefined });
  worker.configure(settings.server, settings.password);
  assert.equal((await worker.tick()).outcome, 'idle', 'a token-signed connector polls the queue');
});

test('the connector bundle is a tar.gz of the connector folder, without logs', async t => {
  const { dir, origin, owner } = setup(t);
  const { GET: bundle } = await import('../src/app/api/connector/bundle/route');
  assert.equal((await bundle(new Request(origin + '/api/connector/bundle'))).status, 401);
  const response = await bundle(new Request(origin + '/api/connector/bundle', { headers: owner }));
  assert.equal(response.status, 200);
  const file = join(dir, 'c.tgz');
  writeFileSync(file, Buffer.from(await response.arrayBuffer()));
  const names = execFileSync('tar', ['-tzf', file], { encoding: 'utf8' }).split('\n').filter(Boolean);
  for (const name of ['connector.mjs', 'connector-worker.mjs', 'flow-renderer.mjs', 'inspect-page.js', 'tools/start-connector.ps1']) assert.ok(names.includes(name), name);
  assert.equal(names.some(name => name.endsWith('.log')), false);
  const out = join(dir, 'out');
  execFileSync('mkdir', ['-p', out]);
  execFileSync('tar', ['-xzf', file, '-C', out]);
  assert.match(execFileSync('cat', [join(out, 'tools/start-connector.ps1')], { encoding: 'utf8' }), /connector\.mjs/, 'files arrive intact');
});

test('the dashboard can tell why an upcoming video has not been made', async t => {
  const { origin, owner } = setup(t);
  await connectTikTokAs(t, origin, 'acc-1');
  const { PUT } = await import('../src/app/dashboard/workspace-data/route');
  const { productionQueue, autoEnqueueScheduledDrafts } = await import('../src/lib/production-scheduler');
  const scheduledAt = new Date(Date.now() + 4 * 3_600_000).toISOString();
  const draftId = '34343434-3434-4343-8343-343434343434';
  const save = (enabled: boolean, version: number) => PUT(new Request(origin + '/dashboard/workspace-data', { method: 'PUT', headers: { ...owner, origin, 'content-type': 'application/json' }, body: JSON.stringify({ version, data: {
    profile: { name: 'Riwa Riwi', persona: 'SELLER', category: 'Kuliner', address: '', hours: '' }, products: [],
    productionProfiles: [{ accountId: 'acc-1', videosPerDay: 1, duration: '10', resolution: '720p', recommendedTimes: ['19:00'], enabled }],
    drafts: [{ id: draftId, caption: 'Coba #jasa', scheduledAt, tiktokAccountId: 'acc-1',
      brief: { title: 'Solusi', persona: 'SELLER', goal: 'x', audience: 'y', tone: 'Santai', duration: '10', resolution: '720p', restrictions: '-', cadence: '-', cta: 'Keranjang kuning' } }] } }) }));
  const first = await save(false, 0);
  assert.equal(first.status, 200);
  autoEnqueueScheduledDrafts();
  assert.deepEqual(productionQueue().map(item => [item.state, item.reason]), [['not_queued', 'production_off']], 'automatic production switched off is named');

  assert.equal((await save(true, (await first.json()).version)).status, 200);
  assert.deepEqual(productionQueue().map(item => [item.state, item.reason]), [['not_queued', 'waiting_scheduler']]);
  autoEnqueueScheduledDrafts();
  assert.deepEqual(productionQueue().map(item => item.state), ['queued'], 'once queued it waits for the PC');
  assert.deepEqual(productionQueue(Date.now(), 'main').map(item => item.profileId), ['main'], 'the open profile sees its own video');
  assert.deepEqual(productionQueue(Date.now(), 'diana'), [], "another profile's videos are not shown");

  const { GET: status } = await import('../src/app/api/flow/status/route');
  t.mock.method(globalThis, 'fetch', (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch);
  const offline = await status(new Request(origin + '/api/flow/status', { headers: owner }));
  assert.equal(offline.status, 503);
  const body = await offline.json();
  assert.equal(body.code, 'flow_host_unavailable');
  assert.equal(body.queue[0].draftId, draftId, 'the queue is shown even while the PC is off');
  assert.ok(body.scheduler.lastRun, 'and when the scheduler last ran');
});

test('a brief tied to a TikTok account that is no longer connected is named, and one click moves it to the connected account', async t => {
  const { origin, owner } = setup(t);
  await connectTikTokAs(t, origin, 'new-account');
  const { PUT } = await import('../src/app/dashboard/workspace-data/route');
  const { productionQueue } = await import('../src/lib/production-scheduler');
  const draftId = '56565656-5656-4565-8565-565656565656';
  const headers = { ...owner, origin, 'content-type': 'application/json' };
  const saved = await PUT(new Request(origin + '/dashboard/workspace-data', { method: 'PUT', headers, body: JSON.stringify({ version: 0, data: {
    profile: { name: 'Riwa Riwi', persona: 'SELLER', category: 'Kuliner', address: '', hours: '' }, products: [],
    productionProfiles: [{ accountId: 'new-account', videosPerDay: 1, duration: '20', resolution: '720p', recommendedTimes: ['19:00'], enabled: true }],
    drafts: [{ id: draftId, caption: 'Coba #jasa', scheduledAt: new Date(Date.now() + 3 * 3_600_000).toISOString(), tiktokAccountId: 'old-account',
      brief: { title: 'Solusi', persona: 'SELLER', goal: 'x', audience: 'y', tone: 'Santai', duration: '15', resolution: '720p', restrictions: '-', cadence: '-', cta: 'Keranjang kuning' } }] } }) }));
  assert.equal(saved.status, 200);
  assert.deepEqual(productionQueue().map(item => item.reason), ['tiktok_disconnected']);

  const { PATCH } = await import('../src/app/api/production/schedule/route');
  assert.equal((await PATCH(new Request(origin + '/api/production/schedule', { method: 'PATCH', headers: owner, body: JSON.stringify({ draftId }) }))).status, 403, 'writes come from the dashboard only');
  const fixed = await PATCH(new Request(origin + '/api/production/schedule', { method: 'PATCH', headers, body: JSON.stringify({ draftId }) }));
  assert.equal(fixed.status, 200);
  assert.deepEqual(productionQueue().map(item => item.state), ['queued'], 'moved to the connected account and queued');
});

test('a render that failed after Flow charged credits is not rendered again by itself', async t => {
  const { origin, owner } = setup(t);
  await connectTikTokAs(t, origin, 'acc-1');
  const { PUT } = await import('../src/app/dashboard/workspace-data/route');
  const { autoEnqueueScheduledDrafts, productionQueue } = await import('../src/lib/production-scheduler');
  const { claimConnectorJob, failConnectorJob, listConnectorJobs, recordBilling } = await import('../src/lib/connector-jobs');
  const draftId = '78787878-7878-4787-8787-787878787878';
  const headers = { ...owner, origin, 'content-type': 'application/json' };
  assert.equal((await PUT(new Request(origin + '/dashboard/workspace-data', { method: 'PUT', headers, body: JSON.stringify({ version: 0, data: {
    profile: { name: 'Riwa', persona: 'SELLER', category: 'Kuliner', address: '', hours: '' }, products: [],
    productionProfiles: [{ accountId: 'acc-1', videosPerDay: 1, duration: '10', resolution: '720p', recommendedTimes: ['19:00'], enabled: true }],
    drafts: [{ id: draftId, caption: 'Coba #x', scheduledAt: new Date(Date.now() + 3 * 3_600_000).toISOString(), tiktokAccountId: 'acc-1',
      brief: { title: 'Solusi', persona: 'SELLER', goal: 'x', audience: 'y', tone: 'Santai', duration: '10', resolution: '720p', restrictions: '-', cadence: '-', cta: 'Keranjang kuning' } }] } }) }))).status, 200);
  const count = () => listConnectorJobs(50).filter(job => job.draftId === draftId).length;

  autoEnqueueScheduledDrafts();
  // Failing before anything was spent: queued again by itself.
  failConnectorJob(claimConnectorJob()!.id, 'no_profile');
  autoEnqueueScheduledDrafts();
  assert.equal(count(), 2, 'a failure before spending is retried');

  // Failing after Flow charged credits: left alone until someone asks.
  const job = claimConnectorJob()!;
  recordBilling(job.id, { charged: 45, estimated: 45 });
  failConnectorJob(job.id, 'flow_render_timeout');
  autoEnqueueScheduledDrafts();
  autoEnqueueScheduledDrafts();
  assert.equal(count(), 2, 'no new render after credits were spent');
  assert.deepEqual(productionQueue().map(item => [item.state, item.retry]), [['failed', true]]);

  const { POST } = await import('../src/app/api/production/schedule/route');
  const retried = await POST(new Request(origin + '/api/production/schedule', { method: 'POST', headers, body: JSON.stringify({ draftId, retry: true }) }));
  assert.equal(retried.status, 200);
  assert.equal(count(), 3, '"Coba lagi" queues it once more');
  assert.deepEqual(productionQueue().map(item => item.state), ['queued']);
});

test('a video takes its profile\'s duration and resolution, unless it was changed for that video alone', async t => {
  const { origin, owner } = setup(t);
  const { PUT } = await import('../src/app/dashboard/workspace-data/route');
  const { durationForDraft, resolutionForDraft } = await import('../src/lib/connector-deliver');
  const headers = { ...owner, origin, 'content-type': 'application/json' };
  const brief = { title: 'Sewa', persona: 'SELLER', goal: 'x', audience: 'y', tone: 'Santai', duration: '30', resolution: '720p', restrictions: '-', cadence: '-', cta: 'Keranjang kuning' };
  const when = new Date(Date.now() + 3 * 3_600_000).toISOString();
  const a = '9a9a9a9a-9a9a-49a9-89a9-9a9a9a9a9a9a', b = '9b9b9b9b-9b9b-49b9-89b9-9b9b9b9b9b9b', c = '9c9c9c9c-9c9c-49c9-89c9-9c9c9c9c9c9c';
  assert.equal((await PUT(new Request(origin + '/dashboard/workspace-data', { method: 'PUT', headers, body: JSON.stringify({ version: 0, data: {
    profile: { name: 'Riwa', persona: 'SELLER', category: 'Kuliner', address: '', hours: '' }, products: [],
    productionProfiles: [
      { accountId: 'akun-a', videosPerDay: 1, duration: '10', resolution: '360p', recommendedTimes: ['19:00'], enabled: true },
      { accountId: 'akun-b', videosPerDay: 1, duration: '20', resolution: '720p', recommendedTimes: ['12:00'], enabled: true }],
    drafts: [
      { id: a, caption: 'a', scheduledAt: when, tiktokAccountId: 'akun-a', brief },
      { id: b, caption: 'b', scheduledAt: new Date(Date.parse(when) + 60_000 * 5).toISOString(), tiktokAccountId: 'akun-b', brief },
      { id: c, caption: 'c', scheduledAt: new Date(Date.parse(when) + 60_000 * 10).toISOString(), tiktokAccountId: 'akun-a', brief: { ...brief, duration: '15' }, qualityOverride: true }] } }) }))).status, 200);
  assert.deepEqual([durationForDraft(a), resolutionForDraft(a)], [10, '360p'], 'profile A');
  assert.deepEqual([durationForDraft(b), resolutionForDraft(b)], [20, '360p'], 'audit 20 Des: profil 720p lama dimigrasi sekali ke default terkunci 360p');
  assert.deepEqual([durationForDraft(c), resolutionForDraft(c)], [15, '720p'], 'changed for this video alone');
});

test('a video ready long after its time moves to the profile\'s next posting time instead of posting at any hour', async t => {
  const { origin, owner } = setup(t);
  const { PUT } = await import('../src/app/dashboard/workspace-data/route');
  const { moveLateDraft } = await import('../src/lib/production-scheduler');
  const headers = { ...owner, origin, 'content-type': 'application/json' };
  const brief = { title: 'Solusi', persona: 'SELLER', goal: 'x', audience: 'y', tone: 'Santai', duration: '10', resolution: '720p', restrictions: '-', cadence: '-', cta: 'Keranjang kuning' };
  const late = 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1', onTime = 'a2a2a2a2-a2a2-4a2a-8a2a-a2a2a2a2a2a2';
  const now = Date.parse('2026-11-30T08:10:00+07:00');
  assert.equal((await PUT(new Request(origin + '/dashboard/workspace-data', { method: 'PUT', headers, body: JSON.stringify({ version: 0, data: {
    profile: { name: 'Riwa', persona: 'SELLER', category: 'Kuliner', address: '', hours: '' }, products: [],
    productionProfiles: [{ accountId: 'akun-a', videosPerDay: 1, duration: '10', resolution: '720p', recommendedTimes: ['19:00'], enabled: true }],
    drafts: [
      { id: late, caption: 'a', scheduledAt: new Date('2026-11-29T19:00:00+07:00').toISOString(), tiktokAccountId: 'akun-a', brief },
      { id: onTime, caption: 'b', scheduledAt: new Date(now - 10 * 60_000).toISOString(), tiktokAccountId: 'akun-a', brief }] } }) }))).status, 200);
  assert.equal(moveLateDraft(onTime, now), undefined, 'a few minutes late still posts now');
  assert.equal(moveLateDraft(late, now), new Date('2026-11-30T19:00:00+07:00').toISOString(), 'last night\'s video posts at tonight\'s 19:00');
});

test('the VPS installer is one command with its own token, and the script it fetches is valid bash', async t => {
  const { origin, owner } = setup(t);
  const { POST: makeCommand } = await import('../src/app/api/connector/installer/route');
  const { GET: script } = await import('../src/app/api/connector/install-script/route');
  assert.equal((await makeCommand(new Request(origin + '/api/connector/installer', { method: 'POST', headers: owner }))).status, 403, 'only from the dashboard');
  const made = await (await makeCommand(new Request(origin + '/api/connector/installer', { method: 'POST', headers: { ...owner, origin } }))).json();
  const token = /Bearer (asikoc_[\w-]+)/.exec(made.command)?.[1];
  assert.ok(token);
  assert.match(made.command, /^ curl -fsSL .*\/api\/connector\/install-script \| bash -s -- --display :99$/);
  assert.equal((await script(new Request(origin + '/api/connector/install-script'))).status, 401);
  const text = await (await script(new Request(origin + '/api/connector/install-script', { headers: { authorization: 'Bearer ' + token } }))).text();
  assert.ok(text.includes(`TOKEN='${token}'`) && text.includes(`SERVER='${origin}'`));
  assert.ok(!text.includes(process.env.ASKO_PRIVATE_PASSWORD!), 'never the owner password');
  const file = join(process.env.ASKO_DB_PATH!, '..', 'install.sh');
  writeFileSync(file, text);
  execFileSync('bash', ['-n', file]);

  // The profile step adds existing Chrome profiles once, with free CDP ports, and keeps the ones already known.
  const snippet = /"\$NODE" -e '([\s\S]*?)' "\$\{PROFILES\[@\]\}"/.exec(text)?.[1];
  assert.ok(snippet);
  const data = join(process.env.ASKO_DB_PATH!, '..', 'data');
  execFileSync('mkdir', ['-p', data, join(data, 'chrome-a')]);
  const run = (...dirs: string[]) => execFileSync('node', ['-e', snippet!, ...dirs], { env: { ...process.env, ASKO_DATA: data }, encoding: 'utf8' });
  run(join(data, 'chrome-a'), join(data, 'missing'));
  run(join(data, 'chrome-a'));
  const profiles = JSON.parse(execFileSync('cat', [join(data, 'profiles.json')], { encoding: 'utf8' }));
  assert.deepEqual(profiles.map((p: { id: string; cdpPort: number; profileDir: string }) => [p.id, p.cdpPort, p.profileDir]), [['vps-1', 9400, join(data, 'chrome-a')]]);
});

test('two connectors (PC and VPS) report side by side, and the dashboard shows them together', async t => {
  const { origin, owner } = setup(t);
  const { recordConnectorStatus, readConnectorStatus } = await import('../src/lib/connector-jobs');
  recordConnectorStatus({ machine: 'DESKTOP-PC', profiles: [{ id: 'sesi-a', status: 'READY', credits: 50 }], worker: { running: true, configured: true, renderer: true, busy: true, lastError: null, handled: 2, failed: 0 } });
  recordConnectorStatus({ machine: 'VM-18-187', profiles: [], worker: { running: true, configured: true, renderer: false, busy: false, lastError: 'not_ready_to_render', handled: 0, failed: 0 } });
  const merged = readConnectorStatus()!;
  assert.equal(merged.fresh, true);
  const status = merged.status as { machines: { machine: string }[]; profiles: { id: string }[]; worker: { busy: boolean; renderer: boolean; lastError: string | null; handled: number } };
  assert.deepEqual(status.machines.map(item => item.machine).sort(), ['DESKTOP-PC', 'VM-18-187']);
  assert.deepEqual(status.profiles.map(item => item.id), ['DESKTOP-PC/sesi-a']);
  assert.equal(status.worker.busy, true, 'busy when any machine renders');
  assert.equal(status.worker.lastError, null, 'the machine that can render speaks for the worker');
  assert.equal(status.worker.handled, 2);
  const { GET } = await import('../src/app/api/flow/status/route');
  t.mock.method(globalThis, 'fetch', (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch);
  const shown = await (await GET(new Request(origin + '/api/flow/status', { headers: owner }))).json();
  assert.equal(shown.machines.length, 2);
});

test('making new installers never cancels the token a running connector signs in with', async t => {
  setup(t);
  const { mintConnectorToken, connectorTokenValid } = await import('../src/lib/connector-token');
  const day = 24 * 3600_000;
  const start = Date.parse('2026-12-01T00:00:00Z');
  const active = mintConnectorToken(start);
  assert.ok(connectorTokenValid('Bearer ' + active, start + 1000), 'the PC connector signs in');
  const downloads = Array.from({ length: 12 }, (_, index) => mintConnectorToken(start + 2000 + index));
  assert.ok(connectorTokenValid('Bearer ' + active, start + 3000), 'still valid after many more installers');
  assert.equal(connectorTokenValid('Bearer ' + downloads[0], start + 3000), false, 'an old installer that was never run expires');
  assert.ok(connectorTokenValid('Bearer ' + downloads[11], start + 3000), 'the newest installer works');
  const unused = mintConnectorToken(start + 4000);
  mintConnectorToken(start + 8 * day);
  assert.equal(connectorTokenValid('Bearer ' + unused, start + 8 * day), false, 'an installer not run within a week expires');
  assert.ok(connectorTokenValid('Bearer ' + active, start + 80 * day), 'a machine that keeps polling stays signed in');
  mintConnectorToken(start + 171 * day);
  assert.equal(connectorTokenValid('Bearer ' + active, start + 171 * day), false, 'a machine silent for 90 days is signed out');
});
