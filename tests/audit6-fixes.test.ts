import assert from 'node:assert/strict';
import { createCipheriv, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import {
  clearRevokedTombstones, legacySlotId, resolveTikTokDeliverTarget,
  revokedAccountTombstone, tiktokLegacyChosenMarker,
  tiktokTargetHoldMarker, type AccountSlot,
} from '../src/lib/account-slots';
import { combinedSlotStatus } from '../src/lib/account-slot-status';
import { sanitizeConnectorReport } from '../src/lib/connector-jobs';
import {
  safeFailCode, safeMachineName, sanitizeFreeText,
  sanitizeTikTokPublishUrl,
} from '../src/lib/connector-resources';
import { autoEnqueueScheduledDrafts } from '../src/lib/production-scheduler';
import {
  claimBrowserPost, enqueueDirectJob, finishBrowserPost,
  listDirectJobs, retryPost,
} from '../src/lib/tiktok-direct-queue';
import { recoverProblemAccounts } from '../connector/account-pick.mjs';
import { createWorker } from '../connector/connector-worker.mjs';
import { captionArrived, captionCharCount } from '../connector/tiktok-poster.mjs';
import { screenInputAllowed } from '../src/components/remote-screen';

// Regression tests for the second audit after review 4
// (audit-kedua-setelah-review4.md): TikTok target fail-closed after
// revoke/deactivate/empty active slot, secret shapes, mixed-version
// strict-schema claims, honest siap, problem recovery, Layar
// eligibility, and the caption threshold.

const storageKey = 'c'.repeat(64);
function freshDb(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'asko-audit6-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  Object.assign(process.env, {
    ASKO_DB_PATH: join(dir, 'test.sqlite'),
    ASKO_STORAGE_KEY: storageKey,
    ASKO_PRIVATE_ORIGIN: 'https://asko.example',
  });
  delete process.env.ASIKO_ACCOUNT_SLOTS;
  delete process.env.TIKTOK_DIRECT_POST;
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
const target = (over: Record<string, unknown> = {}) =>
  resolveTikTokDeliverTarget({
    accountSlots: [], accountSlotTombstones: [],
    draftAccountRef: 'browser:lama', globalAccountRef: 'browser:global',
    businessProfileId: 'main', businessProfileIds: ['main', 'toko'],
    ...over,
  } as Parameters<typeof resolveTikTokDeliverTarget>[0]);

test('kritis: empty/deactivated/revoked TikTok slot never falls back to the old account', () => {
  // Active empty slot parks posting.
  assert.deepEqual(target({ accountSlots: [slot({})] }),
    { ok: false, code: 'tiktok_no_active_slot' });
  // Bound but deactivated slot parks posting.
  assert.deepEqual(
    target({ accountSlots: [slot({ active: false, accountRef: 'browser:baru' })] }),
    { ok: false, code: 'tiktok_no_active_slot' });
  // Hold marker after revoke/deactivate parks posting.
  assert.deepEqual(target({ accountSlotTombstones: [tiktokTargetHoldMarker('main')] }),
    { ok: false, code: 'tiktok_no_active_slot' });
  // Explicit legacy choice restores the draft account.
  assert.deepEqual(target({ accountSlotTombstones: [tiktokLegacyChosenMarker('main')] }),
    { ok: true, accountRef: 'browser:lama', via: 'legacy' });
  // ...but a revoked legacy account stays refused even then.
  assert.equal(target({
    accountSlotTombstones: [tiktokLegacyChosenMarker('main'),
      revokedAccountTombstone('tiktok', 'main', 'browser:lama')],
  }).ok, false);
  // A never-activated empty slot does not park legacy posting.
  assert.deepEqual(target({ accountSlots: [slot({ active: false })] }),
    { ok: true, accountRef: 'browser:lama', via: 'legacy' });
  // Active bound slot wins; revoked active slot parks with its code.
  assert.deepEqual(target({ accountSlots: [slot({ accountRef: 'browser:baru' })] }),
    { ok: true, accountRef: 'browser:baru', via: 'slot' });
  assert.deepEqual(target({
    accountSlots: [slot({ accountRef: 'browser:baru' })],
    accountSlotTombstones: [revokedAccountTombstone('tiktok', 'toko', 'browser:baru')],
  }), { ok: false, code: 'tiktok_slot_revoked' });
});

test('tinggi: scheduler burns no render for held/revoked/global-revoked targets', t => {
  freshDb(t);
  const run = (over: Record<string, unknown>) => {
    seedWorkspace(workspaceWith(over));
    return autoEnqueueScheduledDrafts();
  };
  // Held profile: nothing enqueued.
  assert.equal(run({
    accountSlotTombstones: [tiktokTargetHoldMarker('main')],
  }).created, 0);
  // Draft account revoked: nothing enqueued.
  assert.equal(run({
    accountSlotTombstones: [revokedAccountTombstone('tiktok', 'main', 'browser:lama')],
  }).created, 0);
  // No draft account, global account revoked: nothing enqueued.
  seedWorkspace(workspaceWith({
    drafts: [{ id: DRAFT, brief, caption: 'Caption uji',
      scheduledAt: new Date(Date.now() + 3_600_000).toISOString(),
      profileId: 'main' }],
    tiktokAccountId: 'browser:global',
    accountSlotTombstones: [revokedAccountTombstone('tiktok', 'main', 'browser:global')],
  }));
  assert.equal(autoEnqueueScheduledDrafts().created, 0);
  // No posting account at all: nothing enqueued.
  seedWorkspace(workspaceWith({
    drafts: [{ id: DRAFT, brief, caption: 'Caption uji',
      scheduledAt: new Date(Date.now() + 3_600_000).toISOString(),
      profileId: 'main' }],
  }));
  assert.equal(autoEnqueueScheduledDrafts().created, 0);
});

test('tinggi: direct browser post for a held profile parks in review, never claimed', t => {
  freshDb(t);
  seedWorkspace(workspaceWith({
    accountSlotTombstones: [tiktokTargetHoldMarker('main')],
  }));
  enqueueDirectJob('post-held', 'browser:lama', 'halo',
    Date.now() - 1000, 8, Buffer.from([1, 2, 3]), DRAFT);
  assert.equal(claimBrowserPost(['browser:lama']), undefined,
    'held target is not handed to a window');
  const row = (listDirectJobs() as { id: string; state: string;
    error_code: string | null }[]).find(item => item.id === 'post-held');
  assert.equal(row?.state, 'review');
  assert.equal(row?.error_code, 'tiktok_no_active_slot');
  assert.equal(retryPost(DRAFT), false, 'retry refuses while held');
});

test('tinggi: finish stores a strict TikTok URL without query/fragment', t => {
  freshDb(t);
  seedWorkspace(workspaceWith());
  enqueueDirectJob('post-url', 'browser:lama', 'halo',
    Date.now() - 1000, 8, Buffer.from([1, 2, 3]), DRAFT);
  const claimed = claimBrowserPost(['browser:lama']);
  assert.equal(claimed?.id, 'post-url');
  finishBrowserPost('post-url', { ok: true,
    url: 'https://www.tiktok.com/@lama/video/1234567890123456789?token=abc123SECRET#frag' },
    Date.now(), claimed!.leaseToken);
  const row = (listDirectJobs() as { id: string;
    publish_id: string | null }[]).find(item => item.id === 'post-url');
  assert.equal(row?.publish_id,
    'https://www.tiktok.com/@lama/video/1234567890123456789');
  assert.equal(sanitizeTikTokPublishUrl(
    'https://www.tiktok.com/@lama/video/123?x=1'), undefined, 'short id refused');
  assert.equal(sanitizeTikTokPublishUrl(
    'https://evil.example/@lama/video/1234567890123456789'), undefined);
  assert.equal(sanitizeTikTokPublishUrl(
    'https://user@www.tiktok.com/@lama/video/1234567890123456789'), undefined);
});

test('tinggi: secret shapes are refused/redacted, honest text survives', () => {
  const secret = 'abc123SECRETvalueXYZ0123456789abcd';
  assert.equal(safeMachineName(secret), undefined);
  assert.equal(safeMachineName('abc123SECRET valueXYZ0123 456789abcd'), undefined);
  assert.equal(safeMachineName('VM-18-187-ubuntu'), 'VM-18-187-ubuntu');
  assert.equal(safeMachineName('PC Toko'), 'PC Toko');
  assert.equal(safeFailCode('abc123_SECRET_valueXYZ_0123456789', 'render_failed'),
    'render_failed');
  assert.equal(safeFailCode('flow_not_ready', 'render_failed'), 'flow_not_ready');
  assert.equal(safeFailCode('upload_http_500', 'render_failed'), 'upload_http_500');
  for (const text of [
    'abc123SECRET valueXYZ0123 456789abcd',
    'abc123SECRET:valueXYZ0123:456789abcd',
    `token ${secret}`,
    `${secret}@example.com`,
    'https://x.co/abc123SECRETvalueXYZ',
  ]) {
    assert.ok(!(sanitizeFreeText(text) ?? '').includes('abc123SECRET'), text);
  }
  // Homoglyph key (Cyrillic o) still redacts.
  assert.ok(!(sanitizeFreeText(`t\u043Eken=${secret}`) ?? '').includes('abc123SECRET'));
  assert.equal(sanitizeFreeText('token habis, session berakhir'),
    'token habis, session berakhir');
  assert.equal(sanitizeFreeText('Mesin VM-18-187-ubuntu melapor'),
    'Mesin VM-18-187-ubuntu melapor');
  assert.equal(sanitizeFreeText('cakeddelivery@gmail.com'),
    'cakeddelivery@gmail.com');
  // Report template fields: problem/lastError/trigger/dates are codes.
  const report = sanitizeConnectorReport({
    machine: 'VM-1',
    profiles: [{ id: 'sesi-a', account: 'a@example.com', accounts: [{
      account: 'a@example.com', credits: 90,
      creditsReadAt: '2026-12-16T05:00:00.000Z',
      problem: secret, refreshAt: secret,
    }] }],
    maintenance: { at: secret, trigger: secret },
    worker: { lastError: secret },
  }) as Record<string, any>;
  const flat = JSON.stringify(report);
  assert.ok(!flat.includes('abc123SECRET'), flat);
  assert.equal(report.profiles[0].accounts[0].creditsReadAt,
    '2026-12-16T05:00:00.000Z');
});

test('sedang: siap is honest for unknown renderer/controlling/stale resources/old balance', () => {
  const now = Date.parse('2026-12-16T05:00:00.000Z');
  const flowSlot = slot({ id: 'slot:f', platform: 'flow',
    accountRef: 'a@example.com', credits: 90 });
  const view = (over: Record<string, unknown>) => combinedSlotStatus({
    slots: [flowSlot], planId: 'BUSINESS', now,
    reports: [{ machine: 'VM-1', reportedAt: now, fresh: true,
      worker: { renderer: true, busy: false },
      profiles: [{ id: 'sesi-a', status: 'READY', account: 'a@example.com',
        accounts: [{ account: 'a@example.com', credits: 90,
          creditsReadAt: new Date(now).toISOString() }] }],
      ...over }],
  }).slots[0];
  assert.equal(view({}).status, 'siap');
  assert.equal(view({ worker: { busy: false } }).status,
    'renderer_belum_diketahui');
  assert.equal(view({ worker: { renderer: true, busy: false,
    controlling: true } }).status, 'sedang_dikendalikan');
  assert.equal(view({ resources: { held: false,
    checkedAt: new Date(now - 3_600_000).toISOString() } }).status,
    'data_mesin_basi');
  const oldBalance = view({ profiles: [{ id: 'sesi-a', status: 'READY',
    account: 'a@example.com', accounts: [{ account: 'a@example.com',
      credits: 90,
      creditsReadAt: new Date(now - 3_600_000).toISOString() }] }] });
  assert.equal(oldBalance.status, 'kredit_belum_terbaca',
    'a remembered balance re-reported fresh is not a live balance');
  assert.equal(oldBalance.liveCredits, null);
  assert.equal(oldBalance.creditsReadAt,
    new Date(now - 3_600_000).toISOString());
});

test('sedang: transient problem recovers itself after rest; age gate stays', () => {
  const now = Date.now();
  const accounts = [
    { account: 'a@example.com', problem: 'flow_not_ready' },
    { account: 'b@example.com', problem: 'flow_usage_limit' },
    { account: 'c@example.com', problem: 'account_age_restricted' },
  ];
  const resting = new Map([[accounts[1], now + 60_000]]);
  assert.equal(recoverProblemAccounts(accounts,
    (a: { account: string }) => resting.get(a as never) ?? 0, now), 1,
    'rested account recovers');
  assert.equal(accounts[0].problem, undefined);
  assert.equal(accounts[1].problem, 'flow_usage_limit', 'still resting');
  assert.equal(accounts[2].problem, 'account_age_restricted');
  assert.equal(recoverProblemAccounts(accounts, () => 0, now + 120_000), 1);
  assert.equal(accounts[1].problem, undefined);
});

test('sedang: re-bind in another profile is not trapped by the first tombstone', () => {
  const tombstones = [revokedAccountTombstone('tiktok', 'main', 'browser:baru'),
    revokedAccountTombstone('tiktok', 'toko', 'browser:baru'),
    legacySlotId('tiktok', 'main:browser:baru')];
  const cleared = clearRevokedTombstones(tombstones, 'tiktok', 'toko',
    'browser:baru', ['main', 'toko']);
  assert.deepEqual(cleared, []);
  assert.deepEqual(target({
    accountSlots: [slot({ businessProfileId: 'toko', accountRef: 'browser:baru' })],
    accountSlotTombstones: cleared, businessProfileId: 'toko',
  }), { ok: true, accountRef: 'browser:baru', via: 'slot' });
});

test('sedang: Layar input checks eligibility; release always allowed', () => {
  const now = Date.now();
  const fresh = [{ machine: 'VM-1', screen: true, fresh: true, reportedAt: now }];
  const stale = [{ machine: 'VM-1', screen: true, fresh: false,
    reportedAt: now - 3_600_000 }];
  assert.equal(screenInputAllowed(fresh as never, 'VM-1', 'click'), true);
  assert.equal(screenInputAllowed(stale as never, 'VM-1', 'click'), false);
  assert.equal(screenInputAllowed(stale as never, 'VM-1', 'type'), false);
  assert.equal(screenInputAllowed(stale as never, 'VM-1', 'release'), true);
  assert.equal(screenInputAllowed(null, 'VM-1', 'click'), false);
  assert.equal(screenInputAllowed(fresh as never, '', 'click'), false);
});

test('sedang: caption threshold is >=90% with an upper bound, code points', () => {
  assert.equal(captionArrived(89, 100), false);
  assert.equal(captionArrived(90, 100), true);
  assert.equal(captionArrived(100, 100), true);
  assert.equal(captionArrived(120, 100), false, 'leftover/doubled text refused');
  assert.equal(captionArrived(0, 0), true);
  assert.equal(captionCharCount('a b 😀c'), 4);
});

test('campuran versi: strict-schema old server gets legacy claim payloads, posting lives', async t => {
  const bodies: Record<string, unknown>[] = [];
  let posted = 0;
  // Baseline old server: strict schemas per action; any extra field is
  // 400 invalid_action, exactly the mixed-version hazard.
  const allowed: Record<string, string[]> = {
    claim: ['action'], claim_post: ['action', 'usernames'],
    claim_character: ['action'], finish_post: ['action', 'id', 'ok', 'url', 'scheduled'],
    finish_character: ['action', 'id'], heartbeat_post: ['action', 'id'],
    heartbeat_character: ['action', 'id'], report: ['action', 'status'],
  };
  t.mock.method(globalThis, 'fetch', (async (input: URL | Request | string,
    init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes('/api/connector/post-video'))
      return new Response(new Uint8Array([1, 2, 3]));
    const body = JSON.parse(String(init?.body ?? '{}')) as
      Record<string, unknown>;
    bodies.push(body);
    const action = String(body.action);
    const keys = allowed[action];
    if (!keys || Object.keys(body).some(key => !keys.includes(key)))
      return Response.json({ code: 'invalid_action' }, { status: 400 });
    if (action === 'claim_post')
      return Response.json({ id: '22222222-2222-4222-8222-222222222222', username: 'toko',
        caption: 'halo', scheduledAt: Date.now() });
    if (action.startsWith('finish_') || action.startsWith('heartbeat_'))
      return Response.json({ ok: true });
    return Response.json({ code: 'no_job' });
  }) as unknown as typeof fetch);
  const worker = createWorker({
    claimBackoffMs: 60_000,
    machine: () => 'VM-1',
    canClaim: () => true,
    flowAccounts: () => ['a@example.com'],
    flowProfiles: () => [{ accountRef: 'a@example.com',
      profileRef: 'sesi-a', credits: 90 }],
    postAccounts: () => ['toko'],
    postVideo: async () => { posted++; return {}; },
    pickProfile: () => ({ id: 'sesi-a', account: 'a@example.com' }),
    render: async () => [{ bytes: new Uint8Array([1]), duration: 4 }],
    report: () => ({ ok: true }),
  });
  worker.configure('https://asko.example', 'test-password');
  const outcome = await worker.tick();
  assert.equal(outcome.outcome, 'posted',
    'posting survives the strict-schema old server');
  assert.equal(posted, 1);
  const postClaims = bodies.filter(body => body.action === 'claim_post');
  assert.ok(postClaims.length >= 2, 'new shape tried, then legacy retry');
  assert.deepEqual(Object.keys(postClaims.at(-1)!).sort(),
    ['action', 'usernames'], 'legacy payload is old-schema compatible');
});
