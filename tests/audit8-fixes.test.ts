import assert from 'node:assert/strict';
import { createCipheriv, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import {
  bindRevocationRace, bindSnapshot, revokedAccountTombstone,
  type AccountSlot,
} from '../src/lib/account-slots';
import { combinedSlotStatus } from '../src/lib/account-slot-status';
import {
  sanitizeConnectorBilling, sanitizeConnectorReport,
} from '../src/lib/connector-jobs';
import {
  normalizeConnectorResources, plausibleAccountEmail,
  sanitizeFlowProjectUrl, sanitizeFreeText, sanitizeMachineName,
  sanitizeTikTokPublishUrl,
} from '../src/lib/connector-resources';
import {
  claimBrowserPost, enqueueDirectJob, listDirectJobs,
} from '../src/lib/tiktok-direct-queue';
import { sanitizeMachineName as connectorMachineName } from '../connector/machine-name.mjs';
import { bundleUpdateDecision } from '../connector/maintenance.mjs';
import { createWorker } from '../connector/connector-worker.mjs';
import { captionMatches } from '../connector/tiktok-poster.mjs';

// Regression tests for the fourth audit after review 4
// (audit-keempat-setelah-review4.md): legacy-first claim must not discard
// a job claimed from the new flag-off server, secret chunk-4/letter-only
// shapes + templated report fields + bounded identifiers, and the Sedang
// items (machine-name collisions/homoglyphs, same-release bundle
// divergence, caption meaning words + X/Y detail, bind re-revoke race,
// transient unreadable workspace deferral).

const storageKey = 'e'.repeat(64);
function freshDb(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'asko-audit8-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  Object.assign(process.env, {
    ASKO_DB_PATH: join(dir, 'test.sqlite'),
    ASKO_STORAGE_KEY: storageKey,
  });
  delete process.env.ASIKO_ACCOUNT_SLOTS;
}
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
const DRAFT = '22222222-2222-4222-8222-222222222222';
const JOB = '33333333-3333-4333-8333-333333333333';

// ---- Tinggi 1: legacy-first claim ----

type Body = Record<string, unknown>;
function mockFetch(t: TestContext, handler: (body: Body, url: string) => Response) {
  const bodies: Body[] = [];
  t.mock.method(globalThis, 'fetch', (async (input: URL | Request | string,
    init?: RequestInit) => {
    const url = String(input);
    const body = init?.body && typeof init.body === 'string'
      ? JSON.parse(init.body) as Body : {};
    if (body.action) bodies.push(body);
    return handler(body, url);
  }) as unknown as typeof fetch);
  return bodies;
}
const isLegacyClaim = (body: Body) =>
  body.machine === undefined && body.capabilities === undefined;

test('tinggi: legacy-first post job from new flag-off server is worked once, not discarded', async t => {
  let phase: 'old' | 'new' = 'old';
  let posted = 0;
  const finishes: Body[] = [];
  const bodies = mockFetch(t, (body, url) => {
    if (url.includes('/api/connector/post-video'))
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    if (body.action === 'report') return Response.json({ ok: true });
    if (body.action === 'finish_post') {
      finishes.push(body);
      return Response.json({ ok: true });
    }
    if (body.action === 'claim_post') {
      if (phase === 'old') {
        return isLegacyClaim(body)
          ? Response.json({ code: 'no_job' })
          : Response.json({ code: 'invalid_action' }, { status: 400 });
      }
      // New server, flag OFF: a legacy claim is handed real work with a
      // lease token + excludedAccounts. A re-claim would answer no_job.
      return isLegacyClaim(body)
        ? Response.json({ id: JOB, username: 'toko', caption: 'halo',
            leaseToken: 'lease-token-0123456789abcdef', excludedAccounts: [] })
        : Response.json({ code: 'no_job', excludedAccounts: [] });
    }
    return Response.json({ code: 'no_job' });
  });
  const worker = createWorker({
    machine: () => 'VM-1', canClaim: () => false,
    postAccounts: () => ['toko'],
    postVideo: async () => { posted++; return { url: 'https://www.tiktok.com/@toko/video/7300000000000000001' }; },
    report: () => ({ ok: true }),
  });
  worker.configure('https://asko.example', 'test-password');
  await worker.tick(); // old server: legacy memory armed
  phase = 'new';
  bodies.length = 0;
  const outcome = await worker.tick();
  assert.equal(outcome.outcome, 'posted');
  assert.equal(posted, 1, 'post worked exactly once');
  assert.equal(bodies.filter(body => body.action === 'claim_post').length, 1,
    'no re-claim after a legacy answer that carried a job');
  assert.equal(finishes.length, 1);
  assert.equal(finishes[0].leaseToken, 'lease-token-0123456789abcdef');
});

test('tinggi: legacy-first empty answer from new flag-on server re-claims new shape', async t => {
  let phase: 'old' | 'new' = 'old';
  let posted = 0;
  const bodies = mockFetch(t, (body, url) => {
    if (url.includes('/api/connector/post-video'))
      return new Response(new Uint8Array([1]), { status: 200 });
    if (body.action === 'report') return Response.json({ ok: true });
    if (body.action === 'finish_post') return Response.json({ ok: true });
    if (body.action === 'claim_post') {
      if (phase === 'old') {
        return isLegacyClaim(body)
          ? Response.json({ code: 'no_job' })
          : Response.json({ code: 'invalid_action' }, { status: 400 });
      }
      // Flag ON: legacy shape gets nothing (marker + no_job); the new
      // shape gets the job.
      return isLegacyClaim(body)
        ? Response.json({ code: 'no_job', excludedAccounts: [] })
        : Response.json({ id: JOB, username: 'toko', caption: 'halo',
            leaseToken: 'lease-token-0123456789abcdef', excludedAccounts: [] });
    }
    return Response.json({ code: 'no_job' });
  });
  const worker = createWorker({
    machine: () => 'VM-1', canClaim: () => false,
    postAccounts: () => ['toko'],
    postVideo: async () => { posted++; return {}; },
    report: () => ({ ok: true }),
  });
  worker.configure('https://asko.example', 'test-password');
  await worker.tick();
  phase = 'new';
  bodies.length = 0;
  const outcome = await worker.tick();
  assert.equal(outcome.outcome, 'posted');
  assert.equal(posted, 1);
  const claims = bodies.filter(body => body.action === 'claim_post');
  assert.equal(claims.length, 2, 'legacy empty, then new shape');
  assert.ok(isLegacyClaim(claims[0]) && !isLegacyClaim(claims[1]));
});

test('tinggi: legacy-first render job from new flag-off server is rendered once', async t => {
  let phase: 'old' | 'new' = 'old';
  let rendered = 0;
  const brief = { title: 'Kopi' };
  const bodies = mockFetch(t, (body, url) => {
    if (url.includes('/api/connector/deliver'))
      return Response.json({ id: 'post-1' });
    if (body.action === 'report') return Response.json({ ok: true });
    if (body.action === 'get_brief')
      return Response.json({ id: JOB, brief, duration: 8, resolution: '720p' });
    if (body.action === 'heartbeat') return Response.json({ ok: true });
    if (body.action === 'claim') {
      if (phase === 'old') {
        return isLegacyClaim(body)
          ? Response.json({ code: 'no_job' })
          : Response.json({ code: 'invalid_action' }, { status: 400 });
      }
      return isLegacyClaim(body)
        ? Response.json({ id: JOB, draftId: DRAFT, duration: 8,
            resolution: '720p', brief, credits: 24,
            leaseToken: 'lease-token-0123456789abcdef', excludedAccounts: [] })
        : Response.json({ code: 'no_job', excludedAccounts: [] });
    }
    return Response.json({ code: 'no_job' });
  });
  const worker = createWorker({
    machine: () => 'VM-1', canClaim: () => true,
    flowAccounts: () => ['a@example.com'],
    flowProfiles: () => [],
    postAccounts: () => [],
    pickProfile: async () => ({ account: 'a@example.com' }),
    render: async () => {
      rendered++;
      return { clips: [{ bytes: new Uint8Array([1]), duration: 8 }],
        billing: { charged: 24 } };
    },
    report: () => ({ ok: true }),
  });
  worker.configure('https://asko.example', 'test-password');
  await worker.tick(); // old server, idle, legacy memory armed
  phase = 'new';
  bodies.length = 0;
  const outcome = await worker.tick();
  assert.equal(outcome.outcome, 'delivered');
  assert.equal(rendered, 1, 'render worked exactly once');
  assert.equal(bodies.filter(body => body.action === 'claim').length, 1,
    'no re-claim after a legacy answer that carried a job');
});

test('tinggi: legacy-first empty render answer re-claims new shape (flag on)', async t => {
  let phase: 'old' | 'new' = 'old';
  let rendered = 0;
  const brief = { title: 'Kopi' };
  const bodies = mockFetch(t, (body, url) => {
    if (url.includes('/api/connector/deliver'))
      return Response.json({ id: 'post-1' });
    if (body.action === 'report') return Response.json({ ok: true });
    if (body.action === 'get_brief')
      return Response.json({ id: JOB, brief, duration: 8, resolution: '720p' });
    if (body.action === 'heartbeat') return Response.json({ ok: true });
    if (body.action === 'claim') {
      if (phase === 'old') {
        return isLegacyClaim(body)
          ? Response.json({ code: 'no_job' })
          : Response.json({ code: 'invalid_action' }, { status: 400 });
      }
      return isLegacyClaim(body)
        ? Response.json({ code: 'no_job', excludedAccounts: [],
            waiting: 'no_active_flow_slot' })
        : Response.json({ id: JOB, draftId: DRAFT, duration: 8,
            resolution: '720p', brief, credits: 24,
            leaseToken: 'lease-token-0123456789abcdef', excludedAccounts: [] });
    }
    return Response.json({ code: 'no_job' });
  });
  const worker = createWorker({
    machine: () => 'VM-1', canClaim: () => true,
    flowAccounts: () => ['a@example.com'], flowProfiles: () => [],
    postAccounts: () => [],
    pickProfile: async () => ({ account: 'a@example.com' }),
    render: async () => {
      rendered++;
      return { clips: [{ bytes: new Uint8Array([1]), duration: 8 }],
        billing: { charged: 24 } };
    },
    report: () => ({ ok: true }),
  });
  worker.configure('https://asko.example', 'test-password');
  await worker.tick();
  phase = 'new';
  bodies.length = 0;
  const outcome = await worker.tick();
  assert.equal(outcome.outcome, 'delivered');
  assert.equal(rendered, 1);
  assert.equal(bodies.filter(body => body.action === 'claim').length, 2);
});

// ---- Tinggi 2: secret shapes, templates, bounded identifiers ----

test('tinggi: chunk-4 and letter-only chunk secrets are redacted; legit text survives', () => {
  for (const raw of [
    'abc1 def2 ghi3 jkl4 mno5 pqr6 stu7 vwx8',
    'catatan abc1-def2-ghi3-jkl4 selesai',
    'abcde fghij klmno pqrst uvwxy',
  ]) {
    const clean = sanitizeFreeText(raw, 300) ?? '';
    assert.ok(!clean.includes('abc1') && !clean.includes('abcde'), raw);
  }
  // Legitimate label / display name / note / email are not damaged.
  assert.equal(sanitizeFreeText('Toko Berkah Jaya', 80), 'Toko Berkah Jaya');
  assert.equal(sanitizeFreeText('Flow utama', 80), 'Flow utama');
  assert.equal(sanitizeFreeText('toko kami dari sini', 80),
    'toko kami dari sini');
  assert.equal(
    sanitizeFreeText('Jendela Chrome connector berhenti menjawab', 300),
    'Jendela Chrome connector berhenti menjawab');
  assert.equal(sanitizeFreeText('hubungi cakeddelivery@gmail.com ya', 300),
    'hubungi cakeddelivery@gmail.com ya');
});

test('tinggi: opaque email/username/project-UUID identifiers are bounded', () => {
  assert.equal(
    plausibleAccountEmail('abcdefghijklmnop.qrstuvwxyzab12@example.com'),
    undefined);
  assert.equal(
    plausibleAccountEmail('abcdef12.ghijkl34.mnopqr56@example.com'),
    undefined);
  assert.equal(plausibleAccountEmail('cakeddelivery@gmail.com'),
    'cakeddelivery@gmail.com');
  assert.equal(plausibleAccountEmail('akun.flow.produksi9@example.com'),
    'akun.flow.produksi9@example.com');
  // Username: 24 letter-only and interspersed mixed are opaque in a
  // publish URL; an ordinary handle stays.
  const long = sanitizeTikTokPublishUrl(
    'https://www.tiktok.com/@abcdefghijklmnopqrstuvwx/video/7300000000000000001') ?? '';
  assert.ok(!long.includes('abcdefghij'), long);
  const mixed = sanitizeTikTokPublishUrl(
    'https://www.tiktok.com/@a1b2c3d4e5f/video/7300000000000000001') ?? '';
  assert.ok(!mixed.includes('a1b2c3'), mixed);
  assert.equal(sanitizeTikTokPublishUrl(
    'https://www.tiktok.com/@cakeddelivery/video/7300000000000000001'),
    'https://www.tiktok.com/@cakeddelivery/video/7300000000000000001');
  // Project id: arbitrary hex UUID refused, versioned UUID kept.
  assert.equal(sanitizeFlowProjectUrl(
    'https://flow.google.com/project/abcdef12-3456-7890-abcd-ef1234567890'),
    undefined);
  assert.equal(sanitizeFlowProjectUrl(
    'https://flow.google.com/project/123e4567-e89b-42d3-a456-426614174000'),
    'https://flow.google.com/project/123e4567-e89b-42d3-a456-426614174000');
});

test('tinggi: report free-text fields are templated/canonical, note scrubbed', () => {
  const report = sanitizeConnectorReport({
    machine: 'VM-1',
    profiles: [{ id: 'sesi-a', status: 'READY', account: 'a@example.com',
      accounts: [{ account: 'a@example.com', credits: 90,
        refresh: 'abc1 def2 ghi3 jkl4', refreshKind: 'daily' },
        { account: 'b@example.com', credits: 10,
          refresh: '11:21 AM', refreshKind: 'daily' }],
      tiktok: { username: 'toko', displayName: 'Toko Berkah Jaya' } }],
    tiktok: [{ profileId: 'sesi-a', username: 'abcdefghijklmnopqrstuvwx',
      displayName: 'abcde fghij klmno pqrst uvwxy' }],
    maintenance: { trigger: 'jadwal', items: [
      { id: 'disk', label: 'abc1 def2 ghi3 jkl4', state: 'failed',
        note: 'Disk penuh abc1 def2 ghi3 jkl4 mno5' },
      { id: 'update', label: 'Versi connector', state: 'ok',
        note: 'Versi sama dengan server.' },
    ] },
  }) as Record<string, any>;
  const accounts = report.profiles[0].accounts;
  assert.equal(accounts[0].refresh, undefined, 'chunk secret refresh dropped');
  assert.equal(accounts[1].refresh, '11:21 AM', 'templated refresh kept');
  assert.equal(report.profiles[0].tiktok.displayName, 'Toko Berkah Jaya');
  assert.equal(report.tiktok.length, 0, 'opaque username dropped');
  assert.equal(report.maintenance.items[0].label, 'Ruang disk connector',
    'maintenance label canonical, supplied text never stored');
  assert.ok(!String(report.maintenance.items[0].note).includes('abc1'));
  assert.equal(report.maintenance.items[1].label, 'Versi connector');

  const resources = normalizeConnectorResources({
    held: true, reason: 'abc1 def2 ghi3 jkl4',
    reasons: [{ code: 'swap_used_high', label: 'abc1 def2 100%' }],
    checkedAt: new Date().toISOString(),
  });
  assert.equal(resources?.reasons[0].label, 'Swap terpakai 100%');
  assert.ok(!String(resources?.reason).includes('abc1'));

  const billing = sanitizeConnectorBilling({
    charged: 24, account: 'abcdefghijklmnop.qrstuvwxyzab12@example.com',
    projectUrl: 'https://flow.google.com/project/abcdef12-3456-7890-abcd-ef1234567890',
  });
  assert.equal(billing?.account, undefined);
  assert.equal(billing?.projectUrl, undefined);
  assert.equal(billing?.charged, 24);
});

// ---- Sedang 1: machine names ----

test('sedang: machine-name collisions get distinct suffixes, homoglyphs identical', () => {
  const pairs: [string, string][] = [
    ["PC O'Brien", 'PC O-Brien'],
    ['PC Toko!', 'PC Toko?'],
    ['Café-PC', 'Cafe-PC'],
  ];
  for (const [a, b] of pairs) {
    assert.notEqual(sanitizeMachineName(a), sanitizeMachineName(b),
      `${a} vs ${b} must not collide`);
    assert.equal(sanitizeMachineName(a), connectorMachineName(a), a);
    assert.equal(sanitizeMachineName(b), connectorMachineName(b), b);
  }
  // Cyrillic а: server and connector agree byte for byte.
  const homoglyph = 'M\u0430chine-1';
  assert.equal(sanitizeMachineName(homoglyph),
    connectorMachineName(homoglyph));
  assert.match(sanitizeMachineName(homoglyph) ?? '',
    /^Machine-1-[0-9a-f]{6}$/);
  // Idempotent: the suffixed form sanitises to itself on both sides.
  const suffixed = sanitizeMachineName("PC O'Brien")!;
  assert.equal(sanitizeMachineName(suffixed), suffixed);
  assert.equal(connectorMachineName(suffixed), suffixed);
  // Clean names are untouched.
  assert.equal(sanitizeMachineName('VM-18-187-ubuntu'), 'VM-18-187-ubuntu');
  assert.equal(sanitizeMachineName('PC Toko'), 'PC Toko');
});

// ---- Sedang 2: bundle divergence decision ----

test('sedang: same-release different-hash bundle is diverged, never ok', () => {
  assert.equal(bundleUpdateDecision({ mineVersion: 'aaa', mineRelease: 5,
    serverVersion: 'aaa', serverRelease: 5 }), 'same');
  assert.equal(bundleUpdateDecision({ mineVersion: 'aaa', mineRelease: 5,
    serverVersion: 'bbb', serverRelease: 5 }), 'same_release_diverged');
  assert.equal(bundleUpdateDecision({ mineVersion: 'aaa', mineRelease: 5,
    serverVersion: 'bbb', serverRelease: 6 }), 'update');
  assert.equal(bundleUpdateDecision({ mineVersion: 'aaa', mineRelease: 5,
    serverVersion: 'bbb', serverRelease: 4 }), 'downgrade_refused');
  assert.equal(bundleUpdateDecision({ mineVersion: 'aaa', mineRelease: 5,
    serverVersion: 'bbb', serverRelease: undefined }), 'unknown_release');
});

// ---- Sedang 3: caption meaning words + detail ----

test('sedang: caption negation/price/CTA words are mandatory', () => {
  const want = 'Promo kopi susu aren hari ini tidak mahal cuma 15000 saja '
    + 'klik keranjang kuning sekarang juga ya kak #kopi #promo';
  assert.equal(captionMatches(want, want), true);
  assert.equal(captionMatches(want.replace('tidak ', ''), want), false,
    'losing "tidak" fails');
  assert.equal(captionMatches(want.replace('15000', '99000'), want), false,
    'price change fails');
  assert.equal(captionMatches(want.replace('klik ', ''), want), false,
    'losing the CTA fails');
  const spelled = 'Promo kopi susu aren hari ini cuma lima belas ribu saja '
    + 'klik keranjang kuning sekarang juga ya kak #kopi #promo';
  assert.equal(captionMatches(
    spelled.replace('lima belas', 'sembilan puluh sembilan'), spelled),
    false, 'spelled-out price change fails');
});

test('sedang: caption X/Y detail reaches finish_post as karakter', async t => {
  const finishes: Body[] = [];
  mockFetch(t, (body, url) => {
    if (url.includes('/api/connector/post-video'))
      return new Response(new Uint8Array([1]), { status: 200 });
    if (body.action === 'report') return Response.json({ ok: true });
    if (body.action === 'finish_post') {
      finishes.push(body);
      return Response.json({ ok: true });
    }
    if (body.action === 'claim_post')
      return Response.json({ id: JOB, username: 'toko', caption: 'halo',
        leaseToken: 'lease-token-0123456789abcdef', excludedAccounts: [] });
    return Response.json({ code: 'no_job' });
  });
  const worker = createWorker({
    machine: () => 'VM-1', canClaim: () => false,
    postAccounts: () => ['toko'],
    postVideo: async () => {
      throw Object.assign(new Error('caption_not_set'),
        { code: 'caption_not_set', step: 'caption', retry: true,
          detail: 'caption terbaca 12 dari 500 karakter' });
    },
    report: () => ({ ok: true }),
  });
  worker.configure('https://asko.example', 'test-password');
  const outcome = await worker.tick();
  assert.equal(outcome.outcome, 'post_failed');
  assert.equal(finishes[0].detail,
    'tahap caption: caption terbaca 12 dari 500 karakter');
});

// ---- Sedang 4: bind re-revoke race + status/bind holder consistency ----

test('sedang: re-revoke over an old tombstone during bind is a race', () => {
  const slot = (over: Partial<AccountSlot>): AccountSlot => ({
    id: 'slot:x', platform: 'tiktok', label: 'TikTok',
    businessProfileId: 'main', active: false, allowFallback: false,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    ...over,
  });
  const tombstone = revokedAccountTombstone('tiktok', 'toko', 'browser:toko');
  const boundOther = slot({ id: 'slot:toko', businessProfileId: 'toko',
    accountRef: 'browser:toko' });
  const emptyTarget = slot({ id: 'slot:main' });
  const snapshot = bindSnapshot([boundOther, emptyTarget], [tombstone]);
  // Deliberate re-bind: tombstone already there, slot still present.
  assert.equal(bindRevocationRace(snapshot, [boundOther, emptyTarget],
    [tombstone], 'tiktok', 'browser:toko', ['main', 'toko']), false);
  // Re-revoke during bind: same tombstone string, bound slot gone.
  assert.equal(bindRevocationRace(snapshot, [emptyTarget],
    [tombstone], 'tiktok', 'browser:toko', ['main', 'toko']), true);
  // Brand-new tombstone during bind.
  const fresh = bindSnapshot([emptyTarget], []);
  assert.equal(bindRevocationRace(fresh, [emptyTarget],
    [tombstone], 'tiktok', 'browser:toko', ['main', 'toko']), true);
});

test('sedang: TikTok siap counts holders per window like bind', () => {
  const now = Date.now();
  const slot: AccountSlot = {
    id: 'slot:t', platform: 'tiktok', label: 'TikTok',
    businessProfileId: 'main', accountRef: 'browser:toko', active: true,
    allowFallback: false, createdAt: new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
  };
  const tiktokAccounts = [{ openId: 'browser:toko', username: 'toko',
    status: 'connected' as const, canPublish: true, browser: true }];
  const report = (profiles: unknown[]) => [{
    machine: 'VM-1', reportedAt: now, fresh: true, profiles,
    worker: { renderer: true, busy: false },
  }];
  const status = (reports: unknown[]) => combinedSlotStatus({
    slots: [slot], planId: 'BUSINESS', now,
    reports: reports as never, tiktokAccounts,
  }).slots[0].status;
  assert.equal(status(report([
    { id: 'sesi-a', status: 'READY', tiktok: { username: 'toko' } },
  ])), 'siap');
  assert.notEqual(status(report([
    { id: 'sesi-a', status: 'READY', tiktok: { username: 'toko' } },
    { id: 'sesi-b', status: 'READY', tiktok: { username: 'toko' } },
  ])), 'siap', 'two windows one machine: ambiguous, not siap');
});

// ---- Sedang 5: transient unreadable workspace ----

test('sedang: unreadable workspace defers with reason, then claims by itself', t => {
  freshDb(t);
  seedWorkspace(null);
  enqueueDirectJob('job-deferred', 'browser:lama', 'caption',
    Date.now() - 1000, 8, Buffer.from([1, 2, 3]), DRAFT, undefined,
    undefined, 'main');
  const now = Date.now();
  assert.equal(claimBrowserPost(['browser:lama'], now), undefined);
  const row = () => (listDirectJobs() as
    { id: string; state: string; error_code: string | null }[])
    .find(item => item.id === 'job-deferred');
  assert.deepEqual([row()?.state, row()?.error_code],
    ['scheduled', 'workspace_unreadable']);
  // Workspace reads again (legacy, no slot decision): before the retry
  // time nothing is claimed, after it the job claims and the reason clears.
  seedWorkspace({
    profile: profileFields,
    profiles: [{ ...profileFields, id: 'main' }],
    activeProfileId: 'main', drafts: [],
  });
  assert.equal(claimBrowserPost(['browser:lama'], now + 1000), undefined);
  const claimed = claimBrowserPost(['browser:lama'], now + 61_000);
  assert.equal(claimed?.id, 'job-deferred');
  assert.equal(row()?.error_code, null, 'deferral reason cleared on claim');
});
