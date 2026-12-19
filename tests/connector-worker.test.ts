import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createConnectorJob, getConnectorJob } from '../src/lib/connector-jobs';
import { POST as jobAction } from '../src/app/api/connector/jobs/route';
import { POST as deliver } from '../src/app/api/connector/deliver/route';
import { GET as flowStatus } from '../src/app/api/flow/status/route';
import { CONNECTOR_REPORT_FRESH_MS, readConnectorStatus } from '../src/lib/connector-jobs';
import { createWorker, enterRender, exitRender, isRendering } from '../connector/connector-worker.mjs';
import { seedWorkspaceRow } from './seed-workspace';

// The worker talks to the real AsKO job routes, with fetch routed straight to the route handlers (no network).
function server(t: { after: (fn: () => void) => void; mock: { method: (target: typeof globalThis, name: 'fetch', implementation: typeof fetch) => unknown } }) {
  const dir = mkdtempSync(join(tmpdir(), 'asko-worker-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const origin = 'https://asko.example';
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  const password = 'test-password-that-is-long-enough-1234';
  Object.assign(process.env, { ASKO_PRIVATE_ORIGIN: origin, ASKO_DB_PATH: join(dir, 'test.sqlite'),
    ASKO_STORAGE_KEY: '0'.repeat(64), ASKO_PRIVATE_PASSWORD: password });
  // Production always has a workspace row before jobs exist; without one
  // the queue guards fail closed (PR #59). Seed the drafts these tests
  // render so claim validation sees a real brief.
  seedWorkspaceRow(['77777777-7777-4777-8777-777777777777', '88888888-8888-4888-8888-888888888888',
    '99999999-9999-4999-8999-999999999999', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb']);
  t.mock.method(globalThis, 'fetch', (async (input: URL | Request | string, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    // The dashboard's status route first asks a connector on its own machine; in these tests there is none.
    if (url.startsWith('http://127.0.0.1:')) throw new TypeError('fetch failed');
    assert.ok(url.startsWith(origin), 'the worker must only call the configured server, got ' + url);
    const path = url.slice(origin.length);
    const request = new Request(url, { method: init?.method ?? 'GET', headers: new Headers(init?.headers), body: init?.body });
    return path === '/api/connector/jobs' ? jobAction(request) : deliver(request);
  }) as unknown as typeof fetch);
  return { origin, password };
}

test('a job fails clearly when no renderer is configured, and nothing is uploaded', async t => {
  const { origin, password } = server(t);
  const worker = createWorker({ pickProfile: () => ({ id: 'sesi-a', credits: 50 }) });
  worker.configure(origin, password);
  const jobId = createConnectorJob('77777777-7777-4777-8777-777777777777', 8, '720p', ['sesi-a']).id;
  const outcome = await worker.tick();
  assert.equal(outcome.outcome, 'error');
  assert.equal(outcome.error, 'render_not_configured');
  assert.equal(getConnectorJob(jobId)?.state, 'failed', 'the server is told the job failed');
  assert.equal(getConnectorJob(jobId)?.error, 'render_not_configured');
  assert.equal(worker.state.handled, 0);
});

test('a rendered job reaches deliver, and a refusal from the server fails the job instead of stalling it', async t => {
  const { origin, password } = server(t);
  const worker = createWorker({ pickProfile: (credits: number) => (credits <= 60 ? { id: 'sesi-a', credits: 60 } : undefined) }); // 8 dtk 720p brief terkunci = 60 kredit
  // The clips are not a real video, so the server must refuse the delivery.
  worker.configure(origin, password, async () => [{ bytes: new Uint8Array([1, 2, 3]), duration: 4 }]);
  const jobId = createConnectorJob('88888888-8888-4888-8888-888888888888', 8, '720p', ['sesi-a']).id;
  const outcome = await worker.tick();
  assert.equal(outcome.outcome, 'error');
  assert.equal(outcome.error, 'delivery_failed');
  assert.equal(getConnectorJob(jobId)?.state, 'failed', 'a refused job is not left claimed');
  assert.equal(worker.state.handled, 0);
});

test('the worker is idle on an empty queue, reports a missing profile, and never starts without a server', async t => {
  const { origin, password } = server(t);
  const configured = createWorker({ pickProfile: () => undefined });
  configured.configure(origin, password);
  assert.equal((await configured.tick()).outcome, 'idle', 'an empty queue is not an error');

  createConnectorJob('99999999-9999-4999-8999-999999999999', 8, '720p', ['sesi-a']);
  const noProfile = createWorker({ pickProfile: () => undefined });
  noProfile.configure(origin, password, async () => [{ bytes: new Uint8Array([1]), duration: 4 }]);
  const outcome = await noProfile.tick();
  assert.equal(outcome.outcome, 'waiting');
  assert.equal(outcome.error, 'flow_balance_wait', 'no account can pay yet: the job parks waiting for a readable/refilled balance, never rendered and never permanently failed');

  const bare = createWorker();
  assert.equal((await bare.tick()).outcome, 'fatal', 'no server configured is fatal');
  assert.equal(bare.start('', ''), false, 'and the worker refuses to start');
});

test('the render flag is set for exactly as long as a job is being worked on, success or failure', async t => {
  assert.equal(isRendering(), false, 'idle: no render in progress, so the account panel may be opened');
  const { origin, password } = server(t);
  let seenWhileRendering = null;
  const worker = createWorker({ pickProfile: () => ({ id: 'sesi-a', credits: 50 }) });
  worker.configure(origin, password, async () => {
    seenWhileRendering = isRendering();
    throw Object.assign(new Error('render_boom'), { fail: true });
  });
  createConnectorJob('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 8, '720p', ['sesi-a']);
  const outcome = await worker.tick();
  assert.equal(outcome.outcome, 'error');
  assert.equal(seenWhileRendering, true, 'the flag is on while the renderer runs');
  assert.equal(isRendering(), false, 'and off again after a failure, so credit checks resume');

  // A second job that succeeds must also leave the flag off.
  const ok = createWorker({ pickProfile: () => ({ id: 'sesi-a', credits: 50 }) });
  ok.configure(origin, password, async () => {
    assert.equal(isRendering(), true);
    return [{ bytes: new Uint8Array([1, 2, 3]), duration: 4 }];
  });
  createConnectorJob('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 8, '720p', ['sesi-a']);
  await ok.tick();
  assert.equal(isRendering(), false);

  // The counter is a count, not a boolean: nested renders never clear the flag early.
  enterRender(); enterRender(); exitRender();
  assert.equal(isRendering(), true, 'one of two nested renders is still running');
  exitRender();
  assert.equal(isRendering(), false);
  exitRender();
  assert.equal(isRendering(), false, 'the counter never goes below zero');
});

test('the connector reports its state to the server, and a dashboard on another machine shows it', async t => {
  const { origin, password } = server(t);
  const status = { ok: true, online: true, profiles: [{ id: 'sesi-a', status: 'READY', credits: 20 }],
    worker: { running: true, configured: true, renderer: true, busy: false, lastError: null, handled: 0, failed: 0 } };
  const auth = { authorization: 'Basic ' + Buffer.from('owner:' + password).toString('base64') };

  // Before any report the dashboard says the connector is offline.
  const before = await flowStatus(new Request(origin + '/api/flow/status', { headers: auth }));
  assert.equal(before.status, 503);
  assert.equal((await before.json()).code, 'flow_host_unavailable');

  const worker = createWorker({ pickProfile: () => undefined, report: () => status });
  worker.configure(origin, password);
  assert.equal((await worker.tick()).outcome, 'idle', 'reporting does not change the poll');

  const after = await flowStatus(new Request(origin + '/api/flow/status', { headers: auth }));
  assert.equal(after.status, 200);
  const shown = await after.json();
  assert.equal(shown.via, 'report');
  assert.deepEqual(shown.worker, status.worker, 'the dashboard sees the worker as the connector reported it');
  assert.equal(shown.profiles[0].credits, 20);

  // A report older than the freshness window no longer counts as online.
  assert.equal(readConnectorStatus(Date.now() + CONNECTOR_REPORT_FRESH_MS + 1)?.fresh, false);
  const unauthorized = await flowStatus(new Request(origin + '/api/flow/status'));
  assert.equal(unauthorized.status, 401, 'and the status is only shown to the owner');
});

test('an idle poll reports the connector as not rendering (the dashboard said "Merender video" all day)', async t => {
  const { origin, password } = server(t);
  // The report is taken the way connector.mjs takes it: busy only while a render or a picture is running.
  const worker = createWorker({ report: () => ({ ok: true, online: true, machine: 'VPS', profiles: [],
    worker: { running: true, configured: true, renderer: true, busy: isRendering(), lastError: null, handled: 0, failed: 0 } }) });
  worker.configure(origin, password);
  const outcome = await worker.tick();
  assert.equal(outcome.outcome, 'idle');
  const status = readConnectorStatus()?.status as { worker: { busy: boolean } };
  assert.equal(status.worker.busy, false);
});

test('a paid video the server cannot take is kept on disk and sent again, also after a connector restart', async t => {
  const { origin, password } = server(t);
  const pendingDir = mkdtempSync(join(tmpdir(), 'asko-pending-'));
  t.after(() => rmSync(pendingDir, { recursive: true, force: true }));
  const jobId = createConnectorJob('88888888-8888-4888-8888-888888888888', 8, '720p', ['sesi-a']).id;
  // The server cannot be reached while the clips are sent.
  let down = true;
  const delivered: string[] = [];
  const real = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (async (input: string, init?: RequestInit) => {
    if (String(input).endsWith('/api/connector/deliver')) {
      if (down) throw new TypeError('fetch failed');
      delivered.push(new Headers(init?.headers).get('x-asko-job') ?? '');
      return Response.json({ id: 'post-1' }, { status: 202 });
    }
    return real(input, init);
  }) as unknown as typeof fetch);
  let renders = 0;
  const render = async () => { renders++; return { clips: [{ bytes: new Uint8Array([1, 2, 3]), duration: 4 }], billing: { charged: 20, scenes: [] } }; };
  const worker = createWorker({ pendingDir, pickProfile: () => ({ id: 'sesi-a', credits: 50 }) });
  worker.configure(origin, password, render);
  const first = await worker.tick();
  assert.equal(first.outcome, 'delivery_pending');
  assert.equal(getConnectorJob(jobId)?.state, 'running', 'the job is not failed, so it is never rendered (and paid) twice');
  assert.equal(worker.state.lastError, 'delivery_pending');
  assert.equal((await worker.tick()).outcome, 'delivery_pending', 'no new render while a paid video waits');
  assert.equal(renders, 1);

  // The connector restarts while the server is still down; the job's claim expires meanwhile.
  const restarted = createWorker({ pendingDir, pickProfile: () => ({ id: 'sesi-a', credits: 50 }) });
  restarted.configure(origin, password, render);
  down = false;
  const second = await restarted.tick();
  assert.equal(second.outcome, 'delivered', 'the clips read back from disk are delivered');
  assert.equal(second.id, jobId);
  assert.deepEqual(delivered, [jobId]);
  assert.equal(renders, 1, 'rendered once');
  assert.equal(restarted.pending.size, 0);
  assert.equal((await restarted.tick()).outcome, 'idle', 'nothing left to send');
});

test('a final refusal of a waiting video fails its job and forgets the clips', async t => {
  const { origin, password } = server(t);
  const jobId = createConnectorJob('88888888-8888-4888-8888-888888888888', 8, '720p', ['sesi-a']).id;
  const real = globalThis.fetch;
  let status = 503;
  t.mock.method(globalThis, 'fetch', (async (input: string, init?: RequestInit) => String(input).endsWith('/api/connector/deliver')
    ? Response.json({ code: status === 503 ? 'workspace_unavailable' : 'draft_not_found' }, { status }) : real(input, init)) as unknown as typeof fetch);
  const worker = createWorker({ pickProfile: () => ({ id: 'sesi-a', credits: 50 }) });
  worker.configure(origin, password, async () => [{ bytes: new Uint8Array([1]), duration: 4 }]);
  assert.equal((await worker.tick()).outcome, 'delivery_pending', 'a server error is worth another try');
  status = 404;
  for (const entry of worker.pending.values()) entry.nextAt = 0;
  assert.equal((await worker.tick()).outcome, 'idle');
  assert.equal(worker.pending.size, 0);
  assert.deepEqual([getConnectorJob(jobId)?.state, getConnectorJob(jobId)?.error], ['failed', 'draft_not_found']);
});

test('the product photo and the active background photo are saved for Flow before the render, and removed after it', async t => {
  const { origin, password } = server(t);
  const auth = { authorization: 'Basic ' + Buffer.from('owner:' + password).toString('base64') };
  // The photo routes are served too (the server() mock sends every other path to deliver).
  const { GET: productPhoto } = await import('../src/app/api/connector/product-photo/route');
  const routed = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (async (input: URL | Request | string, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith(origin + '/api/connector/product-photo')) return productPhoto(new Request(url, { headers: new Headers(init?.headers) }));
    return routed(input, init);
  }) as unknown as typeof fetch);
  const draftId = '56565656-5656-4656-8656-565656565656';
  const productId = '57575757-5757-4757-8757-575757575757';
  const product = { id: productId, persona: 'SELLER', category: 'Fashion', name: 'Gamis Jasmine', knowledge: 'Gamis rayon premium.', target: '', shopId: '', weight: 1 };
  const { PUT } = await import('../src/app/dashboard/workspace-data/route');
  const stored = await PUT(new Request(origin + '/dashboard/workspace-data', { method: 'PUT', headers: { ...auth, origin, 'content-type': 'application/json' },
    body: JSON.stringify({ version: 1, data: { profile: { name: 'Studio', persona: 'SELLER', category: 'Fashion', address: '', hours: '' }, products: [product],
      // This test is about reference photos reaching the renderer; the storyboard gate has its own tests.
      productionProfiles: [{ accountId: 'browser:test', businessProfileId: 'main', videosPerDay: 1, duration: '10', resolution: '720p', recommendedTimes: ['19:00'], enabled: true, storyboardMode: 'off' }],
      drafts: [{ id: draftId, caption: 'Gamis baru #gamis', scheduledAt: new Date(Date.now() + 3_600_000).toISOString(), product,
        brief: { title: 'Gamis Jasmine', persona: 'SELLER', goal: 'Kenalkan', audience: 'Muslimah', tone: 'Santai', duration: '10', restrictions: '-', cadence: '-', cta: 'Keranjang kuning' } }] } }) }));
  assert.equal(stored.status, 200);
  const { addMedia } = await import('../src/lib/media');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9]);
  assert.ok('id' in addMedia('admin', { kind: 'product', profile: 'main', target: productId, image: png }));
  assert.ok('id' in addMedia('admin', { kind: 'background', profile: 'main', look: 'Ruang tamu minimalis, dinding krem, tanaman hijau', image: jpeg }));
  const { addCharacter } = await import('../src/lib/characters');
  const face = Buffer.concat([jpeg, Buffer.from([7, 7, 7])]);
  assert.ok('id' in addCharacter('admin', { name: 'Rani', gender: 'female', look: 'Hijab hitam, kulit sawo matang, senyum ramah', source: 'upload', image: face, profile: 'main' }));

  const pending = mkdtempSync(join(tmpdir(), 'asko-pending-'));
  t.after(() => rmSync(pending, { recursive: true, force: true }));
  const { existsSync, readFileSync } = await import('node:fs');
  let seen: { product?: string; background?: string; character?: string; productBytes?: Buffer; backgroundBytes?: Buffer; characterBytes?: Buffer } = {};
  const worker = createWorker({ pendingDir: join(pending, 'pending-deliveries'), pickProfile: () => ({ id: 'sesi-a', credits: 50 }) });
  worker.configure(origin, password, async (job: { brief: { productReference?: string; backgroundReference?: string; characterReference?: string } }) => {
    seen = { product: job.brief.productReference, background: job.brief.backgroundReference, character: job.brief.characterReference,
      characterBytes: job.brief.characterReference ? readFileSync(job.brief.characterReference) : undefined,
      productBytes: job.brief.productReference ? readFileSync(job.brief.productReference) : undefined,
      backgroundBytes: job.brief.backgroundReference ? readFileSync(job.brief.backgroundReference) : undefined };
    throw Object.assign(new Error('flow_not_ready'), { fail: true });
  });
  createConnectorJob(draftId, 10, '720p', ['sesi-a']);
  const outcome = await worker.tick();
  assert.equal(outcome.error, 'flow_not_ready');
  assert.deepEqual(seen.productBytes, png, 'the product photo reached the renderer');
  assert.deepEqual(seen.backgroundBytes, jpeg, 'the background photo reached the renderer');
  assert.match(String(seen.background), /-background\.jpg$/);
  assert.deepEqual(seen.characterBytes, face, 'the character photo reached the renderer');
  assert.match(String(seen.character), /-character\.jpg$/);
  assert.ok(!existsSync(seen.product!) && !existsSync(seen.background!) && !existsSync(seen.character!), 'the photos are removed after the render');
});
