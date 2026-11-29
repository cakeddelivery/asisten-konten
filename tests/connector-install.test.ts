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

test('the installer carries its own connector token, and that token works for the connector routes only', async t => {
  const { origin, owner } = setup(t);
  const { GET: installer } = await import('../src/app/api/connector/installer/route');
  const { POST: jobs } = await import('../src/app/api/connector/jobs/route');
  const { GET: status } = await import('../src/app/api/flow/status/route');

  assert.equal((await installer(new Request(origin + '/api/connector/installer'))).status, 401, 'only the owner or a super admin gets an installer');
  const response = await installer(new Request(origin + '/api/connector/installer', { headers: owner }));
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

  const { GET: status } = await import('../src/app/api/flow/status/route');
  t.mock.method(globalThis, 'fetch', (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch);
  const offline = await status(new Request(origin + '/api/flow/status', { headers: owner }));
  assert.equal(offline.status, 503);
  const body = await offline.json();
  assert.equal(body.code, 'flow_host_unavailable');
  assert.equal(body.queue[0].draftId, draftId, 'the queue is shown even while the PC is off');
  assert.ok(body.scheduler.lastRun, 'and when the scheduler last ran');
});
