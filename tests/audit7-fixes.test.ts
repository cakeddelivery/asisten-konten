import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createCipheriv, randomBytes } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import {
  revokedAccountTombstone, tiktokLegacyChosenMarker,
  tiktokTargetHoldMarker, type AccountSlot,
} from '../src/lib/account-slots';
import { combinedSlotStatus, resolveBind } from '../src/lib/account-slot-status';
import { recordConnectorStatus, sanitizeConnectorReport } from '../src/lib/connector-jobs';
import {
  plausibleAccountEmail, sanitizeFlowProjectUrl, sanitizeFreeText,
  sanitizeMachineName, sanitizeTikTokPublishUrl,
} from '../src/lib/connector-resources';
import {
  claimBrowserPost, enqueueDirectJob, finishBrowserPost,
  holdDirectJobsForProfile, listDirectJobs, reschedulePost, retryPost,
} from '../src/lib/tiktok-direct-queue';
import { screenMachineEligible } from '../src/components/remote-screen';
import { machineNameOf, sanitizeMachineName as connectorMachineName } from '../connector/machine-name.mjs';
import { bundleRelease, selfUpdate } from '../connector/maintenance.mjs';
import { createWorker } from '../connector/connector-worker.mjs';
import { recordAccountProblem, recoverProblemAccounts } from '../connector/account-pick.mjs';
import { captionMatches, READ_CAPTION, SELECTORS } from '../connector/tiktok-poster.mjs';

// Regression tests for the third audit after review 4
// (audit-ketiga-setelah-review4.md): held TikTok fail-closed without a
// draft/workspace, self-update never downgrades, legacy claim memory,
// machine-name sanitisation, secret shapes + scrubber performance, and
// the Sedang items (honest siap, problem recovery, bind, Layar, caption).

const storageKey = 'd'.repeat(64);
function freshDb(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'asko-audit7-'));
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
function seedWorkspace(data: Record<string, unknown> | null) {
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  try {
    db.exec('CREATE TABLE IF NOT EXISTS workspace (id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, payload BLOB NOT NULL)');
    if (data === null) {
      db.prepare('DELETE FROM workspace WHERE id=1').run();
      return;
    }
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
  // The draft is GONE (deleted after enqueue) unless a test adds it back.
  drafts: [],
  ...over,
});
const jobRow = (id: string) =>
  (listDirectJobs() as { id: string; state: string; error_code: string | null }[])
    .find(row => row.id === id);
const enqueue = (id: string, account = 'browser:lama', profile: string | undefined = 'main') =>
  enqueueDirectJob(id, account, 'caption', Date.now() - 1000, 8,
    Buffer.from([1, 2, 3]), DRAFT, undefined, undefined, profile);

test('tinggi: held TikTok parks a direct job whose draft was deleted', t => {
  freshDb(t);
  seedWorkspace(workspaceWith({
    accountSlotTombstones: [tiktokTargetHoldMarker('main')],
  }));
  enqueue('job-held');
  assert.equal(claimBrowserPost(['browser:lama']), undefined,
    'held job is not claimed to the old account');
  assert.deepEqual([jobRow('job-held')?.state, jobRow('job-held')?.error_code],
    ['review', 'tiktok_no_active_slot']);
  assert.equal(retryPost(DRAFT), false, 'retry refused while held');
  assert.equal(reschedulePost(DRAFT, Date.now() + 3_600_000), false,
    'reschedule refused while held');
});

test('tinggi: missing/unreadable workspace fails closed for direct jobs', t => {
  freshDb(t);
  seedWorkspace(null);
  enqueue('job-noworkspace');
  assert.equal(claimBrowserPost(['browser:lama']), undefined,
    'nothing is handed out while the workspace cannot be read');
  // Audit keempat, Sedang 5: deferred with its reason, not parked in
  // review — it retries by itself once the workspace reads again.
  assert.deepEqual([jobRow('job-noworkspace')?.state,
    jobRow('job-noworkspace')?.error_code],
    ['scheduled', 'workspace_unreadable']);
  assert.equal(retryPost(DRAFT), false);
  assert.equal(reschedulePost(DRAFT, Date.now() + 3_600_000), false);
});

test('tinggi: finish after hold/deactivate is refused, never PUBLISH_COMPLETE', t => {
  freshDb(t);
  seedWorkspace(workspaceWith());
  enqueue('job-inflight');
  const claimed = claimBrowserPost(['browser:lama']);
  assert.ok(claimed?.leaseToken, 'legacy workspace claims normally');
  // The slot is deactivated while the post is in flight: hold marker in,
  // in-flight job parked, and the late finish refused.
  seedWorkspace(workspaceWith({
    accountSlotTombstones: [tiktokTargetHoldMarker('main')],
  }));
  assert.equal(holdDirectJobsForProfile('main', 'browser:lama') >= 1, true);
  assert.equal(finishBrowserPost('job-inflight', { ok: true }, Date.now(),
    claimed!.leaseToken), false);
  assert.equal(jobRow('job-inflight')?.state, 'review');
  assert.notEqual(jobRow('job-inflight')?.state, 'PUBLISH_COMPLETE');
});

test('tinggi: explicit legacy choice still works; revoked legacy does not', t => {
  freshDb(t);
  seedWorkspace(workspaceWith({
    accountSlotTombstones: [tiktokLegacyChosenMarker('main')],
  }));
  enqueue('job-legacy');
  const claimed = claimBrowserPost(['browser:lama']);
  assert.equal(claimed?.id, 'job-legacy', 'legacy-chosen + draft gone still claims');
  assert.equal(finishBrowserPost('job-legacy', { ok: true }, Date.now(),
    claimed!.leaseToken), true);

  seedWorkspace(workspaceWith({
    accountSlotTombstones: [tiktokLegacyChosenMarker('main'),
      revokedAccountTombstone('tiktok', 'main', 'browser:lama')],
  }));
  enqueue('job-legacy-revoked');
  assert.equal(claimBrowserPost(['browser:lama']), undefined,
    'revoked old account stays refused even when legacy was chosen');
  assert.equal(jobRow('job-legacy-revoked')?.error_code, 'account_slot_revoked');
});

test('tinggi: secret shapes from the audit are refused/redacted', () => {
  // Chunk-5 secret, space/comma/semicolon separated.
  for (const raw of ['abc12 def34 ghi56 jkl78 mno90',
    'abc12,def34,ghi56,jkl78,mno90', 'abc12;def34;ghi56;jkl78;mno90']) {
    const clean = sanitizeFreeText(raw) ?? '';
    assert.ok(!clean.includes('abc12') && !clean.includes('mno90'), raw);
  }
  // Dotted-letter email and 20-letter local part are not accounts.
  assert.equal(plausibleAccountEmail('abcdef.ghijkl.mnopqr.stuvwx@example.com'), undefined);
  assert.equal(plausibleAccountEmail('abcdefghijklmnopqrst@example.com'), undefined);
  assert.equal(plausibleAccountEmail('akun.flow.produksi9@example.com'),
    'akun.flow.produksi9@example.com');
  const emailText = sanitizeFreeText('hubungi abcdef.ghijkl.mnopqr.stuvwx@example.com ya') ?? '';
  assert.ok(!emailText.includes('abcdef.ghijkl'), emailText);
  // Opaque TikTok username in a publish URL; ordinary handle kept.
  const opaque = sanitizeTikTokPublishUrl(
    'https://www.tiktok.com/@a1b2c3d4e5f6g7h8i9j0k1l2/video/7300000000000000001') ?? '';
  assert.ok(!opaque.includes('a1b2c3d4e5f6'), opaque);
  assert.ok(opaque.includes('/video/7300000000000000001'), opaque);
  assert.equal(sanitizeTikTokPublishUrl('https://www.tiktok.com/@toko.lama/video/7300000000000000001'),
    'https://www.tiktok.com/@toko.lama/video/7300000000000000001');
  // Flow project id: UUID only, a 20-char opaque id is refused.
  assert.equal(sanitizeFlowProjectUrl('https://flow.google.com/project/a1b2c3d4e5f6g7h8i9j0'), undefined);
  assert.equal(sanitizeFlowProjectUrl('https://flow.google.com/project/123e4567-e89b-42d3-a456-426614174000'),
    'https://flow.google.com/project/123e4567-e89b-42d3-a456-426614174000');
  // 28-char lowercase token redacted; ordinary words survive.
  const token = sanitizeFreeText('catatan abcdefghijklmnopqrstuvwxyzab selesai') ?? '';
  assert.ok(!token.includes('abcdefghijklmnopqrstuvwxyzab'), token);
  assert.equal(sanitizeFreeText('token habis, session berakhir'),
    'token habis, session berakhir');
  // maintenance.trigger chunk refused via the report allowlist.
  const report = sanitizeConnectorReport({
    machine: 'VM-1', profiles: [],
    maintenance: { trigger: 'abc12345' },
  }) as { maintenance?: { trigger?: string } };
  assert.equal(report.maintenance?.trigger, undefined);
});

test('tinggi: scrubber is bounded — 50k input scrubs well under 500 ms', () => {
  for (const raw of ['a'.repeat(50_000),
    'abc12 def34 ghi56 jkl78 mno90 '.repeat(2_000),
    'x9'.repeat(25_000)]) {
    const started = performance.now();
    const clean = sanitizeFreeText(raw, 300) ?? '';
    const elapsed = performance.now() - started;
    assert.ok(clean.length <= 300);
    assert.ok(elapsed < 500, `50k scrub took ${elapsed.toFixed(1)} ms`);
  }
});

test('tinggi: machine name sanitisation is identical server + connector', t => {
  freshDb(t);
  for (const raw of ["PC O'Brien", 'VM-18-187-ubuntu', 'DESKTOP-TU2JAL8',
    'PC Toko (Baru)', 'abc123SECRET valueXYZ0123', '']) {
    assert.equal(sanitizeMachineName(raw), connectorMachineName(raw), raw);
  }
  // Lossy sanitisation carries a hash suffix (audit keempat, Sedang 1).
  assert.match(sanitizeMachineName("PC O'Brien") ?? '', /^PC O-Brien-[0-9a-f]{6}$/);
  const refused = machineNameOf('abc123SECRET valueXYZ0123');
  assert.equal(refused.refused, true);
  assert.match(refused.name, /^connector-[0-9a-f]{6}$/);
  assert.notEqual(refused.name, 'default');
  // A report with an unsanitisable machine name is refused explicitly,
  // never filed under a shared default bucket.
  assert.throws(
    () => recordConnectorStatus({ machine: 'abc123SECRET valueXYZ0123', profiles: [] }),
    (error: unknown) => (error as { code?: string }).code === 'machine_name_invalid');
});

test('tinggi: self-update never downgrades a manually installed connector', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'asko-update-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const app = join(dir, 'app');
  mkdirSync(app);
  writeFileSync(join(app, 'connector.mjs'), 'export {};\n');
  writeFileSync(join(app, 'VERSION'), '2026121602\n');
  const bundle = (release: number | null) => {
    const src = join(dir, `src-${release ?? 'none'}`);
    mkdirSync(src, { recursive: true });
    writeFileSync(join(src, 'connector.mjs'), 'export const v = 1;\n');
    if (release !== null) writeFileSync(join(src, 'VERSION'), `${release}\n`);
    const tgz = join(dir, `bundle-${release ?? 'none'}.tgz`);
    execFileSync('tar', ['-czf', tgz, '-C', src, '.']);
    return readFileSync(tgz);
  };
  const fetchFor = (bytes: Buffer) => (async () =>
    new Response(new Uint8Array(bytes), { status: 200 })) as unknown as typeof fetch;
  // Older and pre-VERSION bundles are refused as downgrades; a same-
  // release bundle with different content is reported diverged (audit
  // keempat, Sedang 2), never silently ok. App untouched throughout.
  for (const [release, code] of [[2026121601, 'bundle_not_newer'],
      [2026121602, 'bundle_same_release_diverged'],
      [null, 'bundle_not_newer']] as const) {
    await assert.rejects(
      selfUpdate({ appDir: app, server: 'https://asko.example', auth: 'x',
        fetchImpl: fetchFor(bundle(release)) }),
      (error: unknown) => (error as { code?: string }).code === code);
    assert.equal(bundleRelease(app), 2026121602, 'manual connector kept');
  }
  // A newer bundle updates.
  const version = await selfUpdate({ appDir: app, server: 'https://asko.example',
    auth: 'x', fetchImpl: fetchFor(bundle(2026121603)) });
  assert.ok(version);
  assert.equal(bundleRelease(app), 2026121603);
});

test('tinggi: legacy claim memory invalidates when the server changes', async t => {
  const bodies: Record<string, unknown>[] = [];
  let newServer = false;
  t.mock.method(globalThis, 'fetch', (async (input: URL | Request | string,
    init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    bodies.push(body);
    if (body.action === 'report') return Response.json({ ok: true });
    if (!newServer) {
      // Old strict-schema server: only the legacy shape is accepted.
      if (Object.keys(body).length > 1)
        return Response.json({ code: 'invalid_action' }, { status: 400 });
      return Response.json({ code: 'no_job' });
    }
    // New server: a legacy claim answers with the new-server marker and
    // no job; the new shape is answered normally.
    if (Object.keys(body).length === 1)
      return Response.json({ code: 'no_job', excludedAccounts: [] });
    return Response.json({ code: 'no_job', excludedAccounts: [] });
  }) as unknown as typeof fetch);
  const worker = createWorker({
    machine: () => "PC O'Brien",
    canClaim: () => true,
    flowAccounts: () => ['a@example.com'],
    flowProfiles: () => [{ accountRef: 'a@example.com',
      profileRef: 's'.repeat(120), gate: 'g'.repeat(90),
      problem: 'p'.repeat(200), status: 'READY', credits: 90 }],
    postAccounts: () => [],
    report: () => ({ ok: true }),
  });
  worker.configure('https://asko.example', 'test-password');
  await worker.tick();
  const claims1 = bodies.filter(body => body.action === 'claim');
  assert.ok(claims1.length >= 2, 'new shape refused, legacy retry');
  assert.match(String(claims1[0].machine), /^PC O-Brien-[0-9a-f]{6}$/,
    'machine sanitised before claim');
  const profiles = claims1[0].flowProfiles as { profileRef: string; gate: string; problem: string }[];
  assert.equal(profiles[0].profileRef.length, 80, 'profileRef normalised');
  assert.equal(profiles[0].gate.length, 60, 'gate normalised');
  assert.equal(profiles[0].problem.length, 120, 'problem normalised');

  // The web deploy lands: the next tick must not idle on legacy memory.
  newServer = true;
  bodies.length = 0;
  await worker.tick();
  const claims2 = bodies.filter(body => body.action === 'claim');
  assert.ok(claims2.some(body =>
    /^PC O-Brien-[0-9a-f]{6}$/.test(String(body.machine))),
    'new shape claimed again after the server changed');
});

test('sedang: TikTok siap needs a fresh holder; bind refuses busy/controlling/stale balance', () => {
  const now = Date.now();
  const slot = (over: Partial<AccountSlot>): AccountSlot => ({
    id: 'slot:t', platform: 'tiktok', label: 'TikTok', businessProfileId: 'main',
    accountRef: 'browser:toko', active: true, allowFallback: false,
    createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(),
    ...over,
  });
  const tiktokAccounts = [{ openId: 'browser:toko', username: 'toko',
    status: 'connected' as const, canPublish: true, browser: true }];
  const holder = (over: Record<string, unknown> = {}) => ({
    machine: 'VM-1', reportedAt: now, fresh: true,
    profiles: [{ id: 'sesi-a', status: 'READY', tiktok: { username: 'toko' } }],
    worker: { renderer: true, busy: false }, ...over,
  });
  const status = (reports: unknown[]) => combinedSlotStatus({
    slots: [slot({})], planId: 'BUSINESS', now,
    reports: reports as never, tiktokAccounts,
  }).slots[0].status;
  assert.notEqual(status([]), 'siap', 'connected+canPublish alone is not siap');
  assert.equal(status([holder()]), 'siap', 'fresh holder is siap');
  assert.notEqual(status([holder({ worker: { renderer: true, busy: true } })]), 'siap');
  assert.notEqual(status([holder({ worker: { renderer: true, controlling: true } })]), 'siap');
  assert.notEqual(status([holder({ reportedAt: now - 3_600_000 })]), 'siap',
    'stale holder report is not siap');

  // Bind: Flow controlling/busy/old balance refused; browser TikTok
  // without a fresh holder refused.
  const flowReport = (worker: Record<string, unknown>, creditsReadAt: string) => [{
    machine: 'VM-1', reportedAt: now, fresh: true,
    profiles: [{ id: 'sesi-a', status: 'READY', account: 'a@example.com',
      accounts: [{ account: 'a@example.com', credits: 90, creditsReadAt }] }],
    worker,
  }];
  const freshRead = new Date(now).toISOString();
  assert.equal(resolveBind('flow', { accountRef: 'a@example.com' },
    flowReport({ renderer: true, controlling: true }, freshRead) as never, [], now).ok, false);
  assert.equal(resolveBind('flow', { accountRef: 'a@example.com' },
    flowReport({ renderer: true, busy: true }, freshRead) as never, [], now).ok, false);
  assert.equal(resolveBind('flow', { accountRef: 'a@example.com' },
    flowReport({ renderer: true }, new Date(now - 86_400_000).toISOString()) as never, [], now).ok, false,
    'yesterday balance cannot bind');
  assert.equal(resolveBind('flow', { accountRef: 'a@example.com' },
    flowReport({ renderer: true }, freshRead) as never, [], now).ok, true);
  assert.equal(resolveBind('tiktok', { accountRef: 'browser:toko' }, [],
    tiktokAccounts, now).ok, false, 'browser TikTok needs a fresh holder to bind');
  assert.equal(resolveBind('tiktok', { accountRef: 'browser:toko' },
    [holder()] as never, tiktokAccounts, now).ok, true);
});

test('sedang: non-transient problems recover after rest; usage-limit rest survives restart', () => {
  const now = Date.now();
  const account: Record<string, unknown> = { account: 'a@example.com' };
  recordAccountProblem(account, 'account_not_in_window', now);
  assert.equal(account.problem, 'account_not_in_window');
  assert.ok(Number(account.restingUntil) > now, 'rest persisted on the row');
  // Restart before the rest ends: still resting, problem stands.
  assert.equal(recoverProblemAccounts([account], () => 0, now + 60_000), 0);
  assert.equal(account.problem, 'account_not_in_window');
  // Rest elapsed: recovers by itself.
  assert.equal(recoverProblemAccounts([account], () => 0, now + 31 * 60_000), 1);
  assert.equal(account.problem, undefined);

  // Usage limit with a persisted refill rest is not cleared by restart.
  const limited: Record<string, unknown> = { account: 'b@example.com' };
  recordAccountProblem(limited, 'flow_usage_limit', now, 6 * 3600_000);
  assert.equal(recoverProblemAccounts([limited], () => 0, now + 60_000), 0);
  assert.equal(limited.problem, 'flow_usage_limit');

  // Raw error text never lands in the row; age gate gets no auto-rest.
  const raw: Record<string, unknown> = {};
  recordAccountProblem(raw, 'some raw chrome error text', now);
  assert.equal(raw.problem, 'account_switch_failed');
  const aged: Record<string, unknown> = { gate: 'AGE_RESTRICTED' };
  recordAccountProblem(aged, 'account_age_restricted', now);
  assert.equal(aged.restingUntil, undefined);
  assert.equal(recoverProblemAccounts([aged], () => 0, now + 86_400_000), 0);
});

test('sedang: Layar eligibility needs a recent reportedAt, not just fresh:true', () => {
  const now = Date.now();
  assert.equal(screenMachineEligible(
    { machine: 'VM-1', busy: false, screen: true, fresh: true, reportedAt: now - 3_600_000 }, now),
    false, 'stale reportedAt with fresh:true never opens');
  assert.equal(screenMachineEligible(
    { machine: 'VM-1', busy: false, screen: true, fresh: true, reportedAt: now }, now), true);
  assert.equal(screenMachineEligible(
    { machine: 'VM-1', busy: false, screen: true, fresh: true }, now), false);
});

test('sedang: caption check is content, not only length', () => {
  const want = 'Promo kopi susu aren hari ini cuma lima belas ribu #kopi #promo';
  assert.equal(captionMatches(want, want), true);
  const wrongSameLength = 'Harga teh manis hangat besok hanya dua puluh ribu #teh #diskon';
  assert.equal(captionMatches(wrongSameLength, want), false,
    'wrong text of similar length refused');
  assert.equal(captionMatches(want.replace(' #promo', ''), want), false,
    'missing hashtag refused');
  assert.equal(captionMatches('Promo kopi susu aren hari ini cuma lima belas ribu #kopi #promo 👨‍👩‍👧‍👦',
    'Promo kopi susu aren hari ini cuma lima belas ribu #kopi #promo 👨‍👩‍👧‍👦'), true,
    'family emoji counts as one grapheme');
  assert.ok(!READ_CAPTION.includes(`|| document.querySelector('[contenteditable="true"]')`),
    'no generic contenteditable fallback');
  assert.equal(SELECTORS.caption.length, 1, 'only the caption container selector');
});
