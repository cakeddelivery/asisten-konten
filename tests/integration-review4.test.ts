import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createCipheriv, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { POST } from '../src/app/api/connector/jobs/route';
import {
  excludedAccountsFromTombstones, resolveTikTokDeliverTarget,
  revokedAccountTombstone, type AccountSlot,
} from '../src/lib/account-slots';
import {
  CHARACTER_CLAIM_MS, claimCharacterJob, failCharacterJob, finishCharacterJob,
  listCharacterJobs, queueCharacterJob,
} from '../src/lib/character-jobs';
import { deliverConnectorJob, DeliveryError } from '../src/lib/connector-deliver';
import {
  attachSlotConstraint, claimConnectorJobById, completeConnectorJob,
  createConnectorJob, getConnectorJob, heartbeatConnectorJob,
  readConnectorMachineStatuses, readConnectorStatus, recordBilling,
  recordConnectorStatus, revokeConnectorJobsForSlot,
} from '../src/lib/connector-jobs';
import {
  claimBrowserPost, enqueueDirectJob, finishBrowserPost, listDirectJobs,
  revokeDirectJobsForAccount,
} from '../src/lib/tiktok-direct-queue';
import {
  isExcludedAccount, parseExcludedAccounts,
  revokedAccountTombstone as connectorTombstone,
} from '../connector/account-pick.mjs';
import { createWorker } from '../connector/connector-worker.mjs';
import { recordBrowserAccounts } from '../src/lib/browser-tiktok';
import {
  autoEnqueueScheduledDrafts, draftTikTokAccountId, postingStatus,
} from '../src/lib/production-scheduler';

// Integration of the fourth-review leftovers: post/character lease tokens,
// secret sanitization on store+read, hash-tombstone excludedAccounts on
// claim/report envelopes, per-machine freshness, authoritative TikTok
// deliver target, and revoking in-flight/direct jobs.

const storageKey = 'b'.repeat(64);
function freshDb(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'asko-integration4-'));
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
  return { authorization: 'Basic ' + Buffer.from('owner:test-password-0123456789-abcdefghij').toString('base64') };
}
const post = (body: unknown, headers: Record<string, string>) =>
  POST(new Request('http://localhost/api/connector/jobs', {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  }));

const DRAFT = '11111111-1111-4111-8111-111111111111';
const brief = { title: 'Kopi Susu Aren', persona: 'SELLER', goal: 'Kenalkan', audience: 'Pekerja',
  tone: 'Ramah', duration: '8', restrictions: '-', cadence: 'Harian', cta: 'Keranjang kuning' } as const;
const profileFields = { name: 'Studio', persona: 'SELLER', category: 'Kuliner', address: '', hours: '' };
const slot = (over: Partial<AccountSlot>): AccountSlot => ({
  id: 'slot:1', platform: 'tiktok', label: 'TikTok', businessProfileId: 'main',
  active: true, allowFallback: false,
  createdAt: '2026-12-16T03:00:00.000Z', updatedAt: '2026-12-16T03:00:00.000Z', ...over,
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
  profiles: [{ ...profileFields, id: 'main' }, { ...profileFields, id: 'toko', name: 'Toko' }],
  activeProfileId: 'main',
  drafts: [{ id: DRAFT, brief, caption: 'Caption uji',
    scheduledAt: new Date(Date.now() + 3_600_000).toISOString(),
    profileId: 'main', tiktokAccountId: 'browser:lama' }],
  ...over,
});

test('character lease: claim issues a token, old owner after reclaim is refused', t => {
  freshDb(t);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  queueCharacterJob('admin', { profile: 'main', name: 'Sari', gender: 'female',
    description: 'perempuan berhijab hitam tersenyum ramah' });
  const t0 = Date.now();
  const a = claimCharacterJob(t0);
  assert.ok(a?.leaseToken && a.leaseToken.length >= 16, 'claim issues a lease token');
  assert.equal(failCharacterJob(a!.id, 'flow_not_ready'), false, 'no token, no fail');
  assert.deepEqual(finishCharacterJob(a!.id, png), { error: 'lease_lost' },
    'no token, no finish (fail-closed for an older connector)');
  // A goes silent past the claim; B reclaims with a fresh token.
  const b = claimCharacterJob(t0 + CHARACTER_CLAIM_MS + 1);
  assert.ok(b?.leaseToken && b.leaseToken !== a!.leaseToken, 'reclaim rotates the token');
  const now = t0 + CHARACTER_CLAIM_MS + 2;
  assert.equal(failCharacterJob(a!.id, 'flow_not_ready', a!.leaseToken, now), false,
    'previous owner cannot fail the reclaimed job');
  assert.deepEqual(finishCharacterJob(a!.id, png, a!.leaseToken, now), { error: 'lease_lost' },
    'previous owner cannot save a picture over the reclaim');
  const saved = finishCharacterJob(b!.id, png, b!.leaseToken, now);
  assert.ok('id' in saved && saved.id, 'current owner finishes');
  const listed = listCharacterJobs('admin', 'main');
  assert.equal(listed[0].state, 'done');
  assert.ok(!('leaseToken' in listed[0]), 'dashboard list never carries the token');

  // Expired claim, never reclaimed: finish is still refused.
  queueCharacterJob('admin', { profile: 'main', name: 'Rina', gender: 'female',
    description: 'perempuan berambut panjang tersenyum ramah' });
  const c = claimCharacterJob(t0);
  assert.deepEqual(
    finishCharacterJob(c!.id, png, c!.leaseToken, t0 + CHARACTER_CLAIM_MS + 1),
    { error: 'lease_lost' }, 'expired lease cannot finish');
});

test('post lease: finish needs the claim token inside its lease', async t => {
  const auth = freshDb(t);
  // A readable legacy workspace (no slot decisions): without it the
  // direct queue fails closed and nothing may claim (audit ketiga).
  seedWorkspace(workspaceWith());
  enqueueDirectJob('55555555-5555-4555-8555-555555555555', 'browser:toko', 'caption',
    Date.now() - 1000, 8, Buffer.from([1, 2, 3]), DRAFT);
  const claimed = await (await post(
    { action: 'claim_post', usernames: ['toko'], machine: 'VM-1',
      capabilities: { accountSlots: 1 } }, auth)).json() as
    { id?: string; leaseToken?: string };
  assert.ok(claimed.leaseToken && claimed.leaseToken.length >= 16,
    'claim_post issues a lease token');
  const noToken = await post({ action: 'finish_post', id: claimed.id, ok: true }, auth);
  assert.equal(noToken.status, 409, 'finish without a token fails closed');
  assert.deepEqual(await noToken.json(), { ok: false });
  const wrong = await post({ action: 'finish_post', id: claimed.id, ok: true,
    leaseToken: 'stale-token-0123456789ab' }, auth);
  assert.equal(wrong.status, 409, 'a previous owner token is refused');
  assert.equal((listDirectJobs() as { state: string }[])[0].state, 'posting',
    'refused finishes change nothing');
  const done = await post({ action: 'finish_post', id: claimed.id, ok: true,
    leaseToken: claimed.leaseToken, url: 'https://www.tiktok.com/@toko/video/1' }, auth);
  assert.deepEqual(await done.json(), { ok: true });
  assert.equal((listDirectJobs() as { state: string }[])[0].state, 'PUBLISH_COMPLETE');

  // Lease expired before finish: refused even with the right token, and
  // the sweep puts the post in review instead of counting it posted.
  enqueueDirectJob('66666666-6666-4666-8666-666666666666', 'browser:lain', 'caption',
    Date.now() - 1000, 8, Buffer.from([1, 2, 3]), DRAFT);
  const second = claimBrowserPost(['browser:lain']);
  assert.ok(second?.leaseToken);
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  db.prepare('UPDATE direct_job SET next_check=? WHERE id=?')
    .run(Date.now() - 1, second!.id);
  db.close();
  assert.equal(finishBrowserPost(second!.id, { ok: true }, Date.now(), second!.leaseToken),
    false, 'expired lease cannot finish');
  assert.equal(claimBrowserPost(['browser:lain']), undefined,
    'the expired claim is swept, not re-handed');
  const rows = listDirectJobs() as { id: string; state: string }[];
  assert.equal(rows.find(row => row.id === second!.id)?.state, 'review');
});

test('sanitize: secret free-text and projectUrl query never stored or read back', t => {
  freshDb(t);
  const secret = 'supersecretvalue1234567890';
  recordConnectorStatus({
    machine: 'VM-1', screen: true,
    profiles: [{ id: 'sesi-a', status: 'READY', account: 'a@example.com',
      accounts: [{ account: 'a@example.com', credits: 50,
        problem: `token=${secret}`, refresh: `cookie=${secret}` }],
      tiktok: { username: 'toko', displayName: `session: ${secret}`, loggedIn: true } }],
    tiktok: [{ profileId: 'sesi-a', username: 'toko', displayName: `Bearer ${secret}` }],
    maintenance: { at: '2026-12-16T03:00:00.000Z', trigger: `token=${secret}`,
      items: [{ id: 'disk', label: `api_key=${secret}`, state: 'ok',
        note: `cookie=${secret}; HSID=${secret}` }] },
    worker: { running: true, renderer: true, busy: false,
      lastError: `gagal https://flow.google.com/project/x?token=${secret}` },
  });
  const job = createConnectorJob(DRAFT, 8, '720p', ['sesi-a']);
  const claimed = claimConnectorJobById(job.id);
  assert.equal(recordBilling(job.id, {
    charged: 24, estimated: 24, account: 'a@example.com',
    projectUrl: `https://flow.google.com/project/123e4567-e89b-42d3-a456-426614174000?token=${secret}#frag`,
    cookie: secret, scenes: [{ charged: 24 }],
  }, { leaseToken: claimed!.leaseToken }), true);

  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  const rawStatus = (db.prepare('SELECT payload FROM connector_machine_status').get() as
    { payload: string }).payload;
  const rawBilling = (db.prepare('SELECT billing FROM connector_job WHERE id=?').get(job.id) as
    { billing: string }).billing;
  // An old row written before scrubbing existed, read back sanitized.
  db.prepare(`INSERT INTO connector_machine_status(machine,payload,reported_at) VALUES(?,?,?)`)
    .run('VM-old', JSON.stringify({ machine: 'VM-old',
      worker: { running: true, lastError: `token=${secret}` },
      profiles: [{ id: 'sesi-b', accounts: [{ account: 'b@example.com',
        problem: `Bearer ${secret}` }] }] }), Date.now());
  db.prepare('UPDATE connector_job SET billing=? WHERE id=?').run(JSON.stringify({
    charged: 24, projectUrl: `https://flow.google.com/project/123e4567-e89b-42d3-a456-426614174000?token=${secret}`,
    note: `cookie=${secret}` }), job.id);
  db.close();

  assert.equal(rawStatus.includes(secret), false, 'secret not stored in report');
  assert.equal(rawBilling.includes(secret), false, 'secret not stored in billing');
  assert.match(rawBilling, /flow\.google\.com\/project\/123e4567-e89b-42d3-a456-426614174000"/,
    'projectUrl kept as origin+path only');
  const machines = readConnectorMachineStatuses();
  assert.equal(JSON.stringify(machines).includes(secret), false,
    'secret never read back, old rows included');
  // A plausible account email is an identifier, not a secret: it survives.
  // (A dotted-letter/long-chunk local part is refused; see audit7 tests.)
  const longEmail = 'akun.flow.produksi9@example.com';
  const longReport = recordConnectorStatus({
    machine: 'VM-long', profiles: [{ id: 'sesi-a', account: longEmail,
      accounts: [{ account: longEmail, credits: 10 }] }], tiktok: [],
  });
  assert.equal(JSON.stringify(longReport).includes(longEmail), true);
  const read = getConnectorJob(job.id);
  assert.equal(JSON.stringify(read?.billing).includes(secret), false,
    'old billing row read back sanitized');
  assert.equal((read?.billing as { projectUrl?: string }).projectUrl,
    'https://flow.google.com/project/123e4567-e89b-42d3-a456-426614174000');
});

test('excludedAccounts: hash tombstones match server and connector exactly', async t => {
  const auth = freshDb(t);
  // Same FNV-1a on both sides, flow and tiktok.
  assert.equal(connectorTombstone('flow', '', 'A@Example.com'),
    revokedAccountTombstone('flow', 'main', 'a@example.com'));
  assert.equal(connectorTombstone('tiktok', 'main', 'browser:Toko'),
    revokedAccountTombstone('tiktok', 'main', 'browser:toko'));

  const tombstones = [
    revokedAccountTombstone('flow', 'main', 'a@example.com'),
    revokedAccountTombstone('tiktok', 'toko', 'browser:toko'),
    'slot:dead', 'flow-legacy-0123456789abcdef',
  ];
  const entries = excludedAccountsFromTombstones(tombstones, ['main', 'toko']);
  assert.equal(entries.length, 2, 'only account-identity tombstones are sent');
  assert.equal(JSON.stringify(entries).includes('a@example.com'), false,
    'no plaintext revoked account leaves the server');
  assert.equal(JSON.stringify(entries).includes('browser:toko'), false);

  const parsed = parseExcludedAccounts({ excludedAccounts: entries })!;
  assert.equal(isExcludedAccount('a@example.com', parsed, 'flow'), true);
  assert.equal(isExcludedAccount('b@example.com', parsed, 'flow'), false);
  assert.equal(isExcludedAccount('toko', parsed, 'tiktok'), true,
    'tiktok username matches its browser: tombstone under a known profile');
  assert.equal(isExcludedAccount('lain', parsed, 'tiktok'), false);
  // Persisted keys round-trip (connector restart keeps the exclusion).
  const restored = parseExcludedAccounts({ excludedAccounts: [...parsed] })!;
  assert.equal(isExcludedAccount('a@example.com', restored, 'flow'), true);
  assert.equal(isExcludedAccount('toko', restored, 'tiktok'), true);

  // Claim/report envelopes carry the authoritative list, job or empty.
  seedWorkspace(workspaceWith({ accountSlotTombstones: tombstones }));
  const report = await (await post(
    { action: 'report', status: { machine: 'VM-1', profiles: [], tiktok: [] } },
    auth)).json() as { ok?: boolean; excludedAccounts?: unknown[] };
  assert.equal(report.ok, true);
  assert.equal(report.excludedAccounts?.length, 2, 'report answer carries the list');
  const claim = await (await post(
    { action: 'claim', machine: 'VM-1', capabilities: { accountSlots: 1 },
      flowAccounts: [], flowProfiles: [] }, auth)).json() as
    { code?: string; excludedAccounts?: unknown[] };
  assert.equal(claim.code, 'no_job');
  assert.equal(claim.excludedAccounts?.length, 2, 'empty claim carries the list');
  const draw = await (await post(
    { action: 'claim_character', machine: 'VM-1', capabilities: { accountSlots: 1 } },
    auth)).json() as { code?: string; excludedAccounts?: unknown[] };
  assert.equal(draw.code, 'no_job');
  assert.equal(draw.excludedAccounts?.length, 2, 'empty character claim carries the list');

  // A revoked TikTok window is never handed a post, even with a job waiting.
  enqueueDirectJob('77777777-7777-4777-8777-777777777777', 'browser:toko', 'caption',
    Date.now() - 1000, 8, Buffer.from([1]), DRAFT);
  enqueueDirectJob('88888888-8888-4888-8888-888888888888', 'browser:lain', 'caption',
    Date.now() - 1000, 8, Buffer.from([1]), DRAFT);
  const postClaim = await (await post(
    { action: 'claim_post', usernames: ['toko', 'lain'], machine: 'VM-1',
      capabilities: { accountSlots: 1 } }, auth)).json() as
    { id?: string; username?: string; excludedAccounts?: unknown[] };
  assert.equal(postClaim.username, 'lain', 'revoked account skipped, other account served');
  assert.equal(postClaim.excludedAccounts?.length, 2, 'post claim carries the list');
});

test('worker forwards claim/report envelopes to onServerPayload', async t => {
  const excluded = [{ platform: 'flow', tombstone: 'revoked:flow:0123456789abcdef' }];
  const payloads: Record<string, unknown>[] = [];
  t.mock.method(globalThis, 'fetch', (async (_input: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    if (body.action === 'report') return Response.json({ ok: true, excludedAccounts: excluded });
    return Response.json({ code: 'no_job', excludedAccounts: excluded });
  }) as unknown as typeof fetch);
  const worker = createWorker({
    report: () => ({ machine: 'VM-1' }),
    postAccounts: () => ['toko'],
    postVideo: async () => ({}),
    drawCharacter: async () => ({ bytes: new Uint8Array([1]) }),
    onServerPayload: (payload: Record<string, unknown>) => { payloads.push(payload); },
  });
  worker.configure('https://asko.example', 'test-password');
  const outcome = await worker.tick();
  assert.equal(outcome.outcome, 'idle', 'no_job with excludedAccounts is still an empty claim');
  assert.ok(payloads.length >= 3,
    `report + claim_post + claim envelopes forwarded (got ${payloads.length})`);
  assert.ok(payloads.every(payload => Array.isArray(payload.excludedAccounts)),
    'every forwarded envelope carries the authoritative list');
});

test('machines carry fresh + reportedAt per machine, stale included', t => {
  freshDb(t);
  const now = Date.now();
  recordConnectorStatus({ machine: 'VM-fresh', screen: true, profiles: [], tiktok: [] }, now);
  recordConnectorStatus({ machine: 'VM-old', screen: true, profiles: [], tiktok: [] },
    now - 10 * 60_000);
  const status = readConnectorStatus(now);
  const machines = (status?.status.machines ?? []) as
    { machine: string; fresh?: boolean; reportedAt?: number }[];
  assert.deepEqual(machines.map(item => [item.machine, item.fresh, item.reportedAt]),
    [['VM-fresh', true, now]], 'only the fresh machine is merged, labelled fresh');
  const stale = readConnectorStatus(now + 10 * 60_000);
  const staleMachines = (stale?.status.machines ?? []) as
    { machine: string; fresh?: boolean; reportedAt?: number }[];
  assert.equal(stale?.fresh, false);
  assert.ok(staleMachines.length >= 1 &&
    staleMachines.every(item => item.fresh === false && typeof item.reportedAt === 'number'),
    'stale machines stay visible as stale with their report time');
});

test('deliver target: active TikTok slot wins, revoked target refused', async t => {
  freshDb(t);
  // Pure resolution.
  assert.deepEqual(resolveTikTokDeliverTarget({
    accountSlots: [slot({ accountRef: 'browser:baru' })],
    businessProfileId: 'main', draftAccountRef: 'browser:lama',
    globalAccountRef: 'browser:global',
  }), { ok: true, accountRef: 'browser:baru', via: 'slot' },
  'active slot beats draft and global');
  assert.deepEqual(resolveTikTokDeliverTarget({
    accountSlots: [slot({ accountRef: 'browser:toko' })],
    accountSlotTombstones: [revokedAccountTombstone('tiktok', 'main', 'browser:toko')],
    businessProfileId: 'main', draftAccountRef: 'browser:lain',
  }), { ok: false, code: 'tiktok_slot_revoked' }, 'revoked active slot refuses');
  assert.deepEqual(resolveTikTokDeliverTarget({
    businessProfileId: 'main', businessProfileIds: ['main', 'toko'],
    accountSlotTombstones: [revokedAccountTombstone('tiktok', 'toko', 'browser:toko')],
    draftAccountRef: 'browser:toko',
  }), { ok: false, code: 'tiktok_slot_revoked' },
  'no slot and draft points at a revoked account: refused');
  assert.deepEqual(resolveTikTokDeliverTarget({
    businessProfileId: 'main', draftAccountRef: 'browser:lama',
  }), { ok: true, accountRef: 'browser:lama', via: 'legacy' },
  'no stored slot: legacy target stands');

  // Integration: the finished video is enqueued for the slot account.
  seedWorkspace(workspaceWith({
    accountSlots: [slot({ accountRef: 'browser:baru' })],
  }));
  const job = createConnectorJob(DRAFT, 8, '720p', ['sesi-a']);
  const claimed = claimConnectorJobById(job.id);
  const clipPath = join(mkdtempSync(join(tmpdir(), 'asko-clip-')), 'clip.mp4');
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi',
    '-i', 'testsrc=size=720x1280:rate=30:duration=1', '-f', 'lavfi',
    '-i', 'anullsrc=r=48000:cl=stereo', '-shortest', '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p', '-c:a', 'aac', clipPath]);
  const { readFileSync } = await import('node:fs');
  const delivered = await deliverConnectorJob(job.id,
    [{ bytes: readFileSync(clipPath), duration: 1 }], undefined,
    { leaseToken: claimed!.leaseToken });
  assert.ok('completed' in delivered && delivered.completed === true);
  const direct = listDirectJobs() as { account: string; state: string }[];
  assert.deepEqual(direct.map(item => [item.account, item.state]),
    [['browser:baru', 'scheduled']], 'enqueued for the active slot account, not the draft');

  // Revoked draft target, no slot: delivery refused, nothing enqueued.
  seedWorkspace(workspaceWith({
    drafts: [{ id: DRAFT, brief, caption: 'Caption uji',
      scheduledAt: new Date(Date.now() + 3_600_000).toISOString(),
      profileId: 'main', tiktokAccountId: 'browser:toko' }],
    accountSlotTombstones: [revokedAccountTombstone('tiktok', 'main', 'browser:toko')],
  }));
  const job2 = createConnectorJob(DRAFT, 8, '720p', ['sesi-a']);
  const claimed2 = claimConnectorJobById(job2.id);
  await assert.rejects(
    deliverConnectorJob(job2.id, [{ bytes: Buffer.from([1, 2, 3]), duration: 1 }],
      undefined, { leaseToken: claimed2!.leaseToken }),
    (error: unknown) => error instanceof DeliveryError &&
      error.message === 'tiktok_slot_revoked' && error.status === 409,
    'clear refusal reason, before assembling anything');
  assert.equal((listDirectJobs() as unknown[]).length, 1, 'nothing new enqueued');
  assert.equal(getConnectorJob(job2.id)?.state, 'claimed',
    'the render job itself is not silently completed');
});

test('scheduler: new draft account follows the active TikTok slot', t => {
  freshDb(t);
  const data = workspaceWith({
    accountSlots: [slot({ accountRef: 'browser:baru' })],
    productionProfiles: [
      { accountId: 'browser:lama', videosPerDay: 1, duration: '8', resolution: '720p',
        recommendedTimes: ['19:00'], enabled: false },
      { accountId: 'browser:baru', videosPerDay: 1, duration: '8', resolution: '720p',
        recommendedTimes: ['19:00'], enabled: true },
    ],
  });
  seedWorkspace(data);
  assert.equal(draftTikTokAccountId(data, data.drafts[0]), 'browser:baru');
  recordBrowserAccounts('VM-1', [{ profileId: 'sesi-a', username: 'baru' }]);
  const status = postingStatus('main');
  assert.equal(status?.username, 'baru',
    'posting status names the slot account, not the draft/global one');
  assert.equal(status?.ready, true);
  // The draft queues under the slot account's enabled production profile,
  // even though its own account's profile is disabled.
  assert.equal(autoEnqueueScheduledDrafts().created, 1);
});

test('revoke stops in-flight render and direct jobs from landing', t => {
  freshDb(t);
  seedWorkspace(workspaceWith());
  // Render claimed/running on the revoked Flow slot.
  const job = createConnectorJob(DRAFT, 8, '720p', ['sesi-a']);
  const claimed = claimConnectorJobById(job.id);
  attachSlotConstraint(job.id, {
    slotId: 'slot:1', accountRef: 'a@example.com', businessProfileId: 'main',
    machine: 'VM-1', profileRef: 'sesi-a', allowFallback: false, fallbackSlots: [],
  }, { leaseToken: claimed!.leaseToken });
  assert.equal(heartbeatConnectorJob(job.id, Date.now(),
    { leaseToken: claimed!.leaseToken }), true);
  assert.equal(getConnectorJob(job.id)?.state, 'running');
  assert.equal(revokeConnectorJobsForSlot(
    { slotId: 'slot:1', accountRef: 'a@example.com' }), 1);
  const after = getConnectorJob(job.id);
  assert.deepEqual([after?.state, after?.error], ['failed', 'account_slot_revoked'],
    'in-flight render marked terminal/review');
  assert.equal(heartbeatConnectorJob(job.id, Date.now(),
    { leaseToken: claimed!.leaseToken }), false, 'late heartbeat refused');
  assert.equal(completeConnectorJob(job.id, Date.now(),
    { leaseToken: claimed!.leaseToken }), false, 'late complete refused');

  // Direct posts: scheduled + posting for the revoked TikTok account go to
  // review with the lease cleared; another account is untouched.
  enqueueDirectJob('99999999-9999-4999-8999-999999999999', 'browser:toko', 'caption',
    Date.now() + 3_600_000, 8, Buffer.from([1]), DRAFT);
  enqueueDirectJob('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'browser:toko', 'caption',
    Date.now() - 1000, 8, Buffer.from([1]), DRAFT);
  enqueueDirectJob('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'browser:lain', 'caption',
    Date.now() + 3_600_000, 8, Buffer.from([1]), DRAFT);
  const posting = claimBrowserPost(['browser:toko']);
  assert.equal(posting?.id, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  assert.equal(revokeDirectJobsForAccount('browser:toko'), 2);
  const rows = listDirectJobs() as { id: string; state: string; error_code: string | null }[];
  assert.deepEqual(rows.filter(row => row.id.startsWith('9999') || row.id.startsWith('aaaa'))
    .map(row => [row.state, row.error_code]).sort(),
    [['review', 'account_slot_revoked'], ['review', 'account_slot_revoked']]);
  assert.equal(rows.find(row => row.id.startsWith('bbbb'))?.state, 'scheduled',
    'another account keeps its post');
  assert.equal(finishBrowserPost(posting!.id, { ok: true }, Date.now(),
    posting!.leaseToken), false,
    'the in-flight post finish is refused after revocation');
});
