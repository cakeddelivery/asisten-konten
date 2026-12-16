import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createCipheriv, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { POST } from '../src/app/api/connector/jobs/route';
import {
  resolveTikTokDeliverTarget, revokedAccountTombstone, type AccountSlot,
} from '../src/lib/account-slots';
import { combinedSlotStatus } from '../src/lib/account-slot-status';
import { revokeLimitText } from '../src/lib/account-slot-ui';
import {
  claimCharacterJob, failCharacterJob, heartbeatCharacterJob,
  listCharacterJobs, queueCharacterJob, CHARACTER_CLAIM_MS,
} from '../src/lib/character-jobs';
import { deliverConnectorJob, DeliveryError } from '../src/lib/connector-deliver';
import {
  attachSlotConstraint, claimConnectorJobById, createConnectorJob,
  failConnectorJob, getConnectorJob, heartbeatConnectorJob, recordSlotUse,
  revokeConnectorJobsForSlot, sanitizeConnectorReport,
} from '../src/lib/connector-jobs';
import {
  safeFailCode, safeMachineName, sanitizeFlowProjectUrl, sanitizeFreeText,
} from '../src/lib/connector-resources';
import {
  autoEnqueueScheduledDrafts, browserPostPlan,
} from '../src/lib/production-scheduler';
import {
  approveHeldPost, claimBrowserPost, enqueueDirectJob,
  extendBrowserPostLease, listDirectJobs, moveDirectJobSchedule,
  reschedulePost, retryPost, revokeDirectJobsForAccount, runDirectWorker,
  BROWSER_POST_LEASE_MS,
} from '../src/lib/tiktok-direct-queue';
import { createWorker } from '../connector/connector-worker.mjs';
import {
  maintenanceOnlyWhileHeld, nextGuardReopen, planIdleWindowClose,
} from '../connector/guard-recovery.mjs';

// Regression tests for the audit after review 4 (audit-ulang-setelah-
// review4.md): deliver-vs-revoke race, direct worker/retry revival,
// secret storage through fail code/lease_owner/scrubber/projectUrl,
// guard window recovery + held self-update, mixed-version behaviour,
// UI promise vs deliver behaviour, and the Sedang list.

const storageKey = 'c'.repeat(64);
function freshDb(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'asko-audit5-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  Object.assign(process.env, {
    ASKO_DB_PATH: join(dir, 'test.sqlite'),
    ASKO_STORAGE_KEY: storageKey,
    ASKO_PRIVATE_ORIGIN: 'https://asko.example',
    ASKO_PRIVATE_PASSWORD: 'test-password-0123456789-abcdefghij',
  });
  delete process.env.ASIKO_ACCOUNT_SLOTS;
  delete process.env.TIKTOK_DIRECT_POST;
  return { authorization: 'Basic ' +
    Buffer.from('owner:test-password-0123456789-abcdefghij').toString('base64') };
}
const DRAFT = '11111111-1111-4111-8111-111111111111';
const brief = { title: 'Kopi Susu Aren', persona: 'SELLER', goal: 'Kenalkan',
  audience: 'Pekerja', tone: 'Ramah', duration: '8', restrictions: '-',
  cadence: 'Harian', cta: 'Keranjang kuning' } as const;
const profileFields = { name: 'Studio', persona: 'SELLER', category: 'Kuliner',
  address: '', hours: '' };
const slot = (over: Partial<AccountSlot>): AccountSlot => ({
  id: 'slot:1', platform: 'tiktok', label: 'TikTok', businessProfileId: 'main',
  active: true, allowFallback: false,
  createdAt: '2026-12-16T03:00:00.000Z', updatedAt: '2026-12-16T03:00:00.000Z',
  ...over,
});
function seedWorkspace(data: Record<string, unknown>) {
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  try {
    db.exec('CREATE TABLE IF NOT EXISTS workspace (id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, payload BLOB NOT NULL)');
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', Buffer.from(storageKey, 'hex'), iv);
    const body = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
    db.prepare('INSERT OR REPLACE INTO workspace VALUES (1,1,?)')
      .run(Buffer.concat([iv, cipher.getAuthTag(), body]));
  } finally { db.close(); }
}
const workspaceWith = (over: Record<string, unknown> = {}) => ({
  profile: profileFields,
  profiles: [{ ...profileFields, id: 'main' },
    { ...profileFields, id: 'toko', name: 'Toko' }],
  activeProfileId: 'main',
  drafts: [{ id: DRAFT, brief, caption: 'Caption uji',
    scheduledAt: new Date(Date.now() + 3_600_000).toISOString(),
    profileId: 'main', tiktokAccountId: 'browser:lama' }],
  ...over,
});
function clipBytes(t: TestContext): Buffer {
  const dir = mkdtempSync(join(tmpdir(), 'asko-audit5-clip-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const clipPath = join(dir, 'clip.mp4');
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi',
    '-i', 'testsrc=size=720x1280:rate=30:duration=1', '-f', 'lavfi',
    '-i', 'anullsrc=r=48000:cl=stereo', '-shortest', '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p', '-c:a', 'aac', clipPath]);
  return readFileSync(clipPath);
}
const directRows = () => listDirectJobs() as
  { id: string; account: string; state: string; error_code: string | null }[];

test('kritis: revoke during deliver assemble enqueues no scheduled post', async t => {
  freshDb(t);
  seedWorkspace(workspaceWith({
    accountSlots: [slot({ accountRef: 'browser:baru' })],
  }));
  const job = createConnectorJob(DRAFT, 8, '720p', ['sesi-a']);
  const claimed = claimConnectorJobById(job.id, Date.now(), 'VM-1');
  attachSlotConstraint(job.id, {
    slotId: 'slot:flow', accountRef: 'a@example.com', businessProfileId: 'main',
    machine: 'VM-1', profileRef: 'sesi-a', allowFallback: false, fallbackSlots: [],
  }, { leaseToken: claimed!.leaseToken });
  heartbeatConnectorJob(job.id, Date.now(), { leaseToken: claimed!.leaseToken });
  const clip = clipBytes(t);
  const delivering = deliverConnectorJob(job.id,
    [0, 1, 2, 3].map(() => ({ bytes: clip, duration: 1 })), undefined,
    { leaseToken: claimed!.leaseToken, accountRef: 'a@example.com' });
  // Revoke both slots while ffmpeg is assembling (the auditor's probe):
  // tombstones land first, then the in-flight job/direct revocations.
  await new Promise(resolve => setTimeout(resolve, 50));
  seedWorkspace(workspaceWith({
    accountSlots: [],
    accountSlotTombstones: [
      revokedAccountTombstone('flow', 'main', 'a@example.com'),
      revokedAccountTombstone('tiktok', 'main', 'browser:baru'),
    ],
  }));
  revokeConnectorJobsForSlot({ slotId: 'slot:flow', accountRef: 'a@example.com' });
  revokeDirectJobsForAccount('browser:baru');
  await assert.rejects(delivering, (error: unknown) =>
    error instanceof DeliveryError &&
    ['account_slot_revoked', 'tiktok_slot_revoked'].includes(error.message));
  assert.equal(directRows().filter(row => row.state === 'scheduled').length, 0,
    'no scheduled direct job survives a mid-assemble revoke');
  assert.deepEqual([getConnectorJob(job.id)?.state, getConnectorJob(job.id)?.error],
    ['failed', 'account_slot_revoked']);
});

test('kritis: target switched during assemble refuses retryably, re-deliver lands on new slot', async t => {
  freshDb(t);
  seedWorkspace(workspaceWith({
    accountSlots: [slot({ accountRef: 'browser:baru' })],
  }));
  const job = createConnectorJob(DRAFT, 8, '720p', ['sesi-a']);
  const claimed = claimConnectorJobById(job.id);
  const clip = clipBytes(t);
  const clips = [0, 1, 2, 3].map(() => ({ bytes: clip, duration: 1 }));
  const delivering = deliverConnectorJob(job.id, clips, undefined,
    { leaseToken: claimed!.leaseToken });
  await new Promise(resolve => setTimeout(resolve, 50));
  seedWorkspace(workspaceWith({
    accountSlots: [slot({ accountRef: 'browser:pengganti' })],
  }));
  // The fresh post-assemble read already resolves the new target, so this
  // either lands on the new account directly or refuses retryably; it
  // must never enqueue to the stale account.
  const first = await delivering.catch((error: unknown) => error);
  if (first instanceof DeliveryError) {
    assert.equal(first.message, 'delivery_target_changed');
    assert.equal(directRows().length, 0);
    const again = await deliverConnectorJob(job.id, clips, undefined,
      { leaseToken: claimed!.leaseToken });
    assert.equal(again.completed, true);
  }
  assert.deepEqual(directRows().map(row => [row.account, row.state]),
    [['browser:pengganti', 'scheduled']]);
});

test('tinggi: direct worker does not overwrite a revoke review; retry/reschedule/approve/move refused while tombstoned', async t => {
  freshDb(t);
  seedWorkspace(workspaceWith({
    accountSlotTombstones: [
      revokedAccountTombstone('tiktok', 'main', 'browser:toko')],
  }));
  // API worker: revoke lands while the send is in flight.
  enqueueDirectJob('55555555-5555-4555-8555-555555555555', 'open-1', 'caption',
    Date.now() - 1000, 8, Buffer.from([1, 2, 3]), DRAFT, 'browser:toko');
  const running = runDirectWorker();
  revokeDirectJobsForAccount('browser:toko');
  await running;
  let row = directRows().find(item => item.id.startsWith('5555'))!;
  assert.deepEqual([row.state, row.error_code], ['review', 'account_slot_revoked'],
    'worker result never overwrites the revoke review');

  assert.equal(retryPost(DRAFT), false, 'retry refused while tombstoned');
  assert.equal(reschedulePost(DRAFT, Date.now() + 3_600_000), false,
    'reschedule refused while tombstoned');
  row = directRows().find(item => item.id.startsWith('5555'))!;
  assert.equal(row.state, 'review');

  // Held (qc) post for the revoked account cannot be approved either, and
  // a scheduled post cannot be moved.
  enqueueDirectJob('66666666-6666-4666-8666-666666666666', 'browser:toko',
    'caption', Date.now() + 3_600_000, 8, Buffer.from([1]), DRAFT,
    'browser:toko', 'Shot 1 bermasalah');
  assert.equal(approveHeldPost(DRAFT), false);
  enqueueDirectJob('77777777-7777-4777-8777-777777777777', 'browser:toko',
    'caption', Date.now() + 3_600_000, 8, Buffer.from([1]), DRAFT);
  assert.equal(moveDirectJobSchedule(
    '77777777-7777-4777-8777-777777777777', Date.now() + 7_200_000), false);
  assert.equal(claimBrowserPost(['browser:toko']), undefined,
    'revoked account is never handed a post at the queue itself');

  // Deliberate re-bind clears the tombstone: retry works again.
  seedWorkspace(workspaceWith({ accountSlotTombstones: [] }));
  assert.equal(retryPost(DRAFT), true, 'retry allowed after re-bind');
});

test('tinggi: secret cannot be stored via fail code, lease_owner, character code, scrubber bypasses, projectUrl path', async t => {
  const auth = freshDb(t);
  seedWorkspace(workspaceWith());
  const secret = 'abc123SECRETvalueXYZ0123456789abcd';
  const job = createConnectorJob(DRAFT, 8, '720p', ['sesi-a']);
  const claimed = claimConnectorJobById(job.id, Date.now(), `token=${secret}`);
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  const owner = (db.prepare('SELECT lease_owner FROM connector_job WHERE id=?')
    .get(job.id) as { lease_owner: string | null }).lease_owner;
  db.close();
  assert.equal(owner, null, 'lease_owner never stores key=value text');
  assert.equal(failConnectorJob(job.id, `SID=${secret}`, Date.now(),
    { leaseToken: claimed!.leaseToken }), true);
  assert.equal(getConnectorJob(job.id)?.error, 'render_failed',
    'fail code stored only in safe shape');
  assert.equal(JSON.stringify(getConnectorJob(job.id)).includes(secret), false);

  queueCharacterJob('admin', { profile: 'main', name: 'Sari', gender: 'female',
    description: 'perempuan berhijab hitam tersenyum ramah' });
  const picture = claimCharacterJob()!;
  assert.equal(failCharacterJob(picture.id, `SID=${secret}`, picture.leaseToken), true);
  assert.equal(listCharacterJobs('admin', 'main')[0].error, 'character_failed');

  // Route schema refuses a non-code fail code outright.
  const refused = await POST(new Request('http://localhost/api/connector/jobs', {
    method: 'POST', headers: { 'content-type': 'application/json', ...auth },
    body: JSON.stringify({ action: 'fail', id: job.id, code: `SID=${secret}` }),
  }));
  assert.equal(refused.status, 400);

  for (const raw of [
    'a'.repeat(50), // letters-only long token
    `SID ${secret}`, // key, no separator
    `session id: ${secret}`, // spaced key
    `access token = ${secret}`,
    `api key: ${secret}`,
    `tok\u200ben=${secret}`, // zero-width inside the key
    `gagal https://flow.google.com/project/${secret}`,
  ]) {
    const clean = sanitizeFreeText(raw, 300) ?? '';
    assert.equal(clean.includes(secret), false, raw);
    assert.equal(clean.includes('a'.repeat(50)), false, raw);
  }
  assert.equal(sanitizeFreeText('token habis, session berakhir'),
    'token habis, session berakhir', 'ordinary words survive');
  assert.equal(sanitizeFlowProjectUrl(
    `https://flow.google.com/project/${secret}`), undefined,
    'opaque path segment is not a project id');
  assert.equal(sanitizeFlowProjectUrl(
    'https://flow.google.com/project/123e4567-e89b-12d3-a456-426614174000?x=1'),
    'https://flow.google.com/project/123e4567-e89b-12d3-a456-426614174000');
  assert.equal(sanitizeFlowProjectUrl(
    'https://flow.google.com/u/2/project/123e4567-e89b-42d3-a456-426614174000'),
    'https://flow.google.com/u/2/project/123e4567-e89b-42d3-a456-426614174000');
  assert.equal(safeFailCode('flow_not_ready'), 'flow_not_ready');
  assert.equal(safeFailCode(`SID=${secret}`), 'render_failed');
  assert.equal(safeMachineName('VM-18-187-ubuntu'), 'VM-18-187-ubuntu');
  assert.equal(safeMachineName('PC Toko'), 'PC Toko');
  assert.equal(safeMachineName(`token=${secret}`), undefined);
  const report = sanitizeConnectorReport(
    { machine: `token=${secret}`, profiles: [], tiktok: [] });
  assert.equal(report.machine, undefined);
});

test('tinggi: guard-closed windows reopen after recovery; held self-update is cooled down, never on disk hold', () => {
  const profiles = [
    { id: 'a', cdpPort: 9400, accounts: [{ account: 'a@example.com' }] },
    { id: 'b', cdpPort: 9401, tiktok: { username: 'toko' },
      accounts: [{ account: 'b@example.com' }] },
    { id: 'c', cdpPort: 9402, accounts: [] },
  ];
  // Keep the TikTok window; close the rest.
  assert.deepEqual(planIdleWindowClose(profiles, 1).map(p => p.id), ['a', 'c']);
  assert.deepEqual(planIdleWindowClose(profiles, 3), []);

  const closed = [
    { id: 'a', cdpPort: 9400, guardClosed: true },
    { id: 'c', cdpPort: 9402, guardClosed: true,
      guardReopenFailedAt: 1_000_000 },
  ];
  const now = 2_000_000;
  assert.equal(nextGuardReopen(closed, { held: true, now }), undefined,
    'never reopen into a held machine');
  assert.equal(nextGuardReopen(closed, { busy: true, now }), undefined);
  assert.equal(nextGuardReopen(closed, { now, lastReopenAt: now - 1000 }),
    undefined, 'spacing between reopens');
  assert.equal(nextGuardReopen(closed, { now })?.id, 'a',
    'one window at a time after recovery');
  assert.equal(nextGuardReopen([closed[1]], { now: 1_100_000 }), undefined,
    'failed open waits out its retry cooldown');
  assert.equal(nextGuardReopen([closed[1]], { now })?.id, 'c');

  assert.equal(maintenanceOnlyWhileHeld({ held: false }), undefined);
  assert.deepEqual(maintenanceOnlyWhileHeld({ held: true, now,
    lastHeldUpdateAt: now - 1000 }), ['disk'], 'update cooled down');
  assert.deepEqual(maintenanceOnlyWhileHeld({ held: true, now: now + 7 * 3600_000,
    lastHeldUpdateAt: 0, reasons: [{ code: 'ram_used_high' }] }),
    ['disk', 'update'], 'held machine can still receive the guard fix');
  assert.deepEqual(maintenanceOnlyWhileHeld({ held: true, now: now + 7 * 3600_000,
    lastHeldUpdateAt: 0, reasons: [{ code: 'disk_free_low' }] }),
    ['disk'], 'no download into a full disk');
});

const ORIGIN = 'https://asko.example';
const JOB_ID = '11111111-1111-4111-8111-111111111111';
const DRAFT_ID = '22222222-2222-4222-8222-222222222222';
const LEASE = 'lease-token-for-tests-0123456789';
type Handler = (body: Record<string, unknown>) => Response | Promise<Response>;
function workerHarness(t: TestContext, handler: Handler,
  options: Record<string, unknown> = {}) {
  const counters = { pick: 0, render: 0, post: 0, draw: 0,
    actions: [] as string[], bodies: [] as Record<string, unknown>[],
    order: [] as string[] };
  t.mock.method(globalThis, 'fetch', (async (input: URL | Request | string,
    init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.endsWith('/api/connector/deliver'))
      return Response.json({ id: 'post-1' }, { status: 202 });
    if (url.includes('/api/connector/post-video'))
      return new Response(new Uint8Array([1, 2, 3]));
    const body = JSON.parse(String(init?.body ?? '{}')) as
      Record<string, unknown>;
    counters.actions.push(String(body.action));
    counters.order.push(String(body.action));
    counters.bodies.push(body);
    return handler(body);
  }) as unknown as typeof fetch);
  const worker = createWorker({
    claimBackoffMs: 60_000,
    pickProfile: () => { counters.pick++; counters.order.push('pick');
      return { id: 'sesi-a', account: 'a@example.com', credits: 50 }; },
    render: async () => { counters.render++;
      return [{ bytes: new Uint8Array([1, 2, 3]), duration: 4 }]; },
    postAccounts: () => ['toko'],
    postVideo: async () => { counters.post++; return {}; },
    drawCharacter: async () => { counters.draw++;
      return { bytes: new Uint8Array([1]) }; },
    ...options,
  });
  worker.configure(ORIGIN, 'test-password');
  return { worker, counters };
}
const validJob = () => ({ id: JOB_ID, draftId: DRAFT_ID, duration: 8,
  resolution: '720p', state: 'claimed', profileIds: ['sesi-a'],
  brief: { title: 'Gamis Jasmine' }, credits: 24, leaseToken: LEASE });

test('campuran versi: new connector + old server renders nothing, post still works', async t => {
  // Old server claim answer: a job without a lease token.
  const old = workerHarness(t, body => body.action === 'claim'
    ? Response.json({ ...validJob(), leaseToken: undefined })
    : Response.json({ code: 'no_job' }), { postAccounts: undefined });
  const outcome = await old.worker.tick();
  assert.equal(outcome.outcome, 'claim_error');
  assert.equal(outcome.error, 'claim_server_too_old');
  assert.deepEqual([old.counters.pick, old.counters.render], [0, 0],
    'no window moved, no credit spent against an old server');

  // Post claim without a lease (old server) still posts.
  const post = workerHarness(t, body => body.action === 'claim_post'
    ? Response.json({ id: JOB_ID, username: 'toko', caption: 'halo' })
    : Response.json({ ok: true }));
  const posted = await post.worker.tick();
  assert.equal(posted.outcome, 'posted');
  assert.equal(post.counters.post, 1);
});

test('sedang: pickProfile only after verified heartbeat; legacy used account recorded', async t => {
  const refused = workerHarness(t, body => {
    if (body.action === 'claim_post') return Response.json({ code: 'no_job' });
    if (body.action === 'claim') return Response.json(validJob());
    if (body.action === 'get_brief') return Response.json(validJob());
    if (body.action === 'heartbeat') return Response.json({ ok: false });
    return Response.json({ code: 'no_job' });
  });
  const outcome = await refused.worker.tick();
  assert.equal(outcome.outcome, 'lease_unverified');
  assert.equal(refused.counters.pick, 0,
    'window never moved for a job whose lease was not verified');
  assert.equal(refused.counters.render, 0);

  const ok = workerHarness(t, body => {
    if (body.action === 'claim_post') return Response.json({ code: 'no_job' });
    if (body.action === 'claim') return Response.json(validJob());
    if (body.action === 'get_brief') return Response.json(validJob());
    if (body.action === 'heartbeat') return Response.json({ ok: true });
    return Response.json({ code: 'no_job' });
  });
  assert.equal((await ok.worker.tick()).outcome, 'delivered');
  const order = ok.counters.order;
  assert.ok(order.indexOf('heartbeat') < order.indexOf('pick'),
    'verified heartbeat precedes pickProfile');
  const heartbeats = ok.counters.bodies.filter(b => b.action === 'heartbeat');
  assert.equal(heartbeats.at(-1)?.usedAccountRef, 'a@example.com',
    'legacy pool account recorded so revoke can stop the in-flight job');
});

test('sedang: post/character lease heartbeat runs while working; lib extension is owner-only', async t => {
  const post = workerHarness(t, body => body.action === 'claim_post'
    ? Response.json({ id: JOB_ID, username: 'toko', caption: 'halo',
        leaseToken: LEASE })
    : Response.json({ ok: true }), {
    heartbeatMs: 5,
    postVideo: async () => {
      await new Promise(resolve => setTimeout(resolve, 40));
      return {};
    },
  });
  assert.equal((await post.worker.tick()).outcome, 'posted');
  assert.ok(post.counters.actions.includes('heartbeat_post'),
    'post lease extended during a slow upload');

  freshDb(t);
  seedWorkspace(workspaceWith());
  enqueueDirectJob('88888888-8888-4888-8888-888888888888', 'browser:toko',
    'caption', Date.now() - 1000, 8, Buffer.from([1]), DRAFT);
  const claimed = claimBrowserPost(['browser:toko'])!;
  const t0 = Date.now();
  assert.equal(extendBrowserPostLease(claimed.id, 'token-lain', t0), false);
  assert.equal(extendBrowserPostLease(claimed.id, claimed.leaseToken, t0), true);
  assert.equal(extendBrowserPostLease(claimed.id, claimed.leaseToken,
    t0 + BROWSER_POST_LEASE_MS + 1), false, 'expired lease stays expired');

  queueCharacterJob('admin', { profile: 'main', name: 'Sari', gender: 'female',
    description: 'perempuan berhijab hitam tersenyum ramah' });
  const picture = claimCharacterJob(t0)!;
  assert.equal(heartbeatCharacterJob(picture.id, 'token-lain', t0), false);
  assert.equal(heartbeatCharacterJob(picture.id, picture.leaseToken, t0), true);
  assert.equal(heartbeatCharacterJob(picture.id, picture.leaseToken,
    t0 + CHARACTER_CLAIM_MS + 1), false);
});

test('sedang: legacy in-flight job stops on revoke via recorded used account', t => {
  freshDb(t);
  seedWorkspace(workspaceWith());
  const job = createConnectorJob(DRAFT, 8, '720p', ['sesi-a']);
  const claimed = claimConnectorJobById(job.id);
  heartbeatConnectorJob(job.id, Date.now(), { leaseToken: claimed!.leaseToken });
  assert.equal(recordSlotUse(job.id, { accountRef: 'a@example.com' },
    { leaseToken: claimed!.leaseToken }), true, 'legacy used account recorded');
  assert.equal(revokeConnectorJobsForSlot({ accountRef: 'a@example.com' }), 1,
    'legacy in-flight render is stopped, not only slot-bound jobs');
  assert.equal(getConnectorJob(job.id)?.error, 'account_slot_revoked');
});

test('sedang: TikTok revocation is account-wide across business profiles', () => {
  const tombstones = [revokedAccountTombstone('tiktok', 'main', 'browser:toko')];
  assert.deepEqual(resolveTikTokDeliverTarget({
    accountSlots: [slot({ businessProfileId: 'toko', accountRef: 'browser:toko' })],
    accountSlotTombstones: tombstones,
    businessProfileId: 'toko', businessProfileIds: ['main', 'toko'],
    draftAccountRef: 'browser:lain',
  }), { ok: false, code: 'tiktok_slot_revoked' },
  'active slot in another profile still refuses the revoked account');
});

test('sedang: status siap needs resting/busy/renderer truth; TikTok slot gets its machine', () => {
  const now = Date.now();
  const report = (over: Record<string, unknown> = {}) => ({
    machine: 'VM-1', reportedAt: now, fresh: true, screen: true,
    profiles: [{ id: 'sesi-a', status: 'READY', account: 'a@example.com',
      accounts: [{ account: 'a@example.com', credits: 90,
        creditsReadAt: new Date(now).toISOString() }],
      tiktok: { username: 'toko', loggedIn: true } }],
    worker: { renderer: true, busy: false }, ...over,
  });
  const flow = slot({ platform: 'flow', accountRef: 'a@example.com',
    profileRef: 'sesi-a' });
  const statusOf = (reports: unknown[]) => combinedSlotStatus({
    slots: [flow], planId: 'BUSINESS', reports: reports as never, now,
  }).slots[0];
  assert.equal(statusOf([report()]).status, 'siap');
  assert.equal(statusOf([report({ worker: { renderer: true, busy: false,
    posting: true } })]).status, 'mesin_sibuk', 'posting counts as busy');
  assert.equal(statusOf([report({ worker: { renderer: false, busy: false } })]).status,
    'terputus', 'a machine that cannot render is never siap');
  const resting = report();
  (resting.profiles[0].accounts[0] as Record<string, unknown>).resting = true;
  assert.equal(statusOf([resting]).status, 'sedang_istirahat');

  const tiktok = combinedSlotStatus({
    slots: [slot({ platform: 'tiktok', accountRef: 'browser:toko' })],
    planId: 'BUSINESS', reports: [report()] as never, now,
    tiktokAccounts: [{ openId: 'browser:toko', username: 'toko',
      status: 'connected', canPublish: true }],
  }).slots[0];
  assert.equal(tiktok.status, 'siap');
  assert.equal(tiktok.liveMachine, 'VM-1',
    'TikTok slot knows its machine, so the Layar link can be offered');
});

test('sedang: scheduler never burns a render for a revoked slot; browserPostPlan follows the slot', async t => {
  freshDb(t);
  const productionProfiles = [
    { accountId: 'browser:lama', videosPerDay: 1, duration: '8',
      resolution: '720p', recommendedTimes: ['19:00'], enabled: true,
      browserPrivacy: 'private' },
    { accountId: 'browser:baru', videosPerDay: 1, duration: '8',
      resolution: '720p', recommendedTimes: ['19:00'], enabled: true,
      browserPrivacy: 'public' },
  ];
  seedWorkspace(workspaceWith({
    accountSlots: [slot({ accountRef: 'browser:baru' })],
    productionProfiles,
  }));
  const plan = await browserPostPlan(DRAFT);
  assert.equal(plan.privacy, 'public',
    'privacy follows the slot account, not the draft account');

  seedWorkspace(workspaceWith({
    accountSlots: [slot({ accountRef: 'browser:baru' })],
    accountSlotTombstones: [
      revokedAccountTombstone('tiktok', 'main', 'browser:baru')],
    productionProfiles,
  }));
  assert.equal(autoEnqueueScheduledDrafts().created, 0,
    'revoked slot target queues no render');
});

test('tinggi: UI promise matches deliver behaviour; Layar validates before fetching frames', () => {
  const ui = readFileSync(join(process.cwd(),
    'src/components/account-slots.tsx'), 'utf8');
  assert.equal(ui.includes('Draft lama tetap ke akun semula'), false);
  assert.match(ui, /draft lama yang belum terposting sama-sama diposting ke akun slot aktif/);
  assert.match(revokeLimitText, /ditandai berhenti untuk ditinjau/);
  const screen = readFileSync(join(process.cwd(),
    'src/components/remote-screen.tsx'), 'utf8');
  assert.match(screen, /const \[machine, setMachine\] = useState\(''\)/,
    'frame fetch never starts from the URL machine');
  assert.match(screen, /if \(!machine \|\| !machineEligible\) return;/,
    'frame loop gated on validated freshness');
  const connector = readFileSync(join(process.cwd(),
    'connector/connector.mjs'), 'utf8');
  assert.match(connector, /restingUntil/,
    'connector reports resting state');
  assert.match(connector, /flowProfiles: \(\) => \{ recoverProblems\(\); return allCandidates\(\)\.map/,
    'connector sends readiness for every detected account');
  const readme = readFileSync(join(process.cwd(),
    'connector/README.md'), 'utf8');
  assert.match(readme, /Connector baru dulu, di semua mesin/);
  assert.match(readme, /Jangan web dulu/);
});
