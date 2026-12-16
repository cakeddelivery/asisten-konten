import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cleanLegacySourcesForRevokedSlot, clearRevokedTombstones, guardWorkspaceSlotFields,
  isRevokedAccount, orphanSlotIds, revokedAccountTombstone, slotTombstonesFor,
  withValidRetention, type AccountSlot,
} from '../src/lib/account-slots';
import { flowSlotConstraint, slotAffinity, validSlotConstraint } from '../src/lib/account-slot-queue';
import { combinedSlotStatus, resolveBind } from '../src/lib/account-slot-status';
import { fallbackLimitText, revokeLimitText, slotStatusLabel } from '../src/lib/account-slot-ui';
import {
  normalizeConnectorResources, sanitizeFlowProjectUrl, sanitizeFreeText,
  sanitizeSecretBearingValue, SECRET_REDACTED,
} from '../src/lib/connector-resources';
import { linkTikTok, tiktokLinkRevoked } from '../src/lib/profiles';

const nowIso = '2026-12-16T03:00:00.000Z';
const now = Date.parse(nowIso);
const slot = (over: Partial<AccountSlot>): AccountSlot => ({
  id: 'slot:1', platform: 'flow', label: 'Flow utama', businessProfileId: 'main',
  accountRef: 'a@example.com', active: true, allowFallback: false,
  createdAt: nowIso, updatedAt: nowIso, ...over,
});

test('fallback same-machine only: constraint, affinity, and shape all refuse cross-machine', () => {
  const data = {
    accountSlots: [
      slot({ machine: 'VM-1', profileRef: 'sesi-a', allowFallback: true }),
      slot({ id: 'slot:2', accountRef: 'b@example.com', active: false, machine: 'VM-2', profileRef: 'sesi-b' }),
      slot({ id: 'slot:3', accountRef: 'c@example.com', active: false, machine: 'VM-1', profileRef: 'sesi-c' }),
    ],
  };
  const decision = flowSlotConstraint(data, 'main', 'BUSINESS');
  assert.equal(decision.ok, true);
  if (!decision.ok) return;
  assert.deepEqual(decision.constraint.fallbackSlots.map(item => item.slotId), ['slot:3'],
    'cross-machine fallback is not even offered');
  assert.equal(validSlotConstraint({ ...decision.constraint,
    fallbackSlots: [{ slotId: 'x', accountRef: 'b@example.com', machine: 'VM-2' }] }), false);
  assert.equal(validSlotConstraint({ ...decision.constraint, profileRef: 'session-' }), false,
    'empty profileRef suffix is malformed');

  const constraint = { ...decision.constraint, fallbackSlots: [
    { slotId: 'slot:3', accountRef: 'c@example.com', machine: 'VM-1', profileRef: 'sesi-c' }] };
  const claim = (flowProfiles: unknown, machine = 'VM-1') =>
    slotAffinity(constraint, { machine, flowProfiles: flowProfiles as never }, { creditsNeeded: 24, now });
  // Fallback-only machine: active account elsewhere, never claims.
  assert.deepEqual(claim([{ accountRef: 'c@example.com', profileRef: 'sesi-c', credits: 90 }], 'VM-2'),
    { ok: false, reason: 'machine_mismatch' });
  assert.deepEqual(slotAffinity({ ...constraint, machine: undefined },
    { machine: 'VM-2', flowProfiles: [{ accountRef: 'c@example.com', profileRef: 'sesi-c', credits: 90 }] },
    { creditsNeeded: 24, now }),
    { ok: false, reason: 'account_not_detected' }, 'no active account here: no fallback claim');
  // Active problem/resting/unknown balance here: no fallback either.
  for (const activePair of [
    { accountRef: 'a@example.com', profileRef: 'sesi-a', credits: 0, problem: 'flow_not_ready' },
    { accountRef: 'a@example.com', profileRef: 'sesi-a', credits: 0, resting: true },
    { accountRef: 'a@example.com', profileRef: 'sesi-a', credits: 0, status: 'DISCONNECTED' },
  ]) {
    assert.deepEqual(claim([activePair,
      { accountRef: 'c@example.com', profileRef: 'sesi-c', credits: 90 }]),
      { ok: false, reason: 'account_not_ready' }, JSON.stringify(activePair));
  }
  // Proven-insufficient healthy active on this machine: fallback serves.
  assert.deepEqual(claim([
    { accountRef: 'a@example.com', profileRef: 'sesi-a', credits: 5 },
    { accountRef: 'c@example.com', profileRef: 'sesi-c', credits: 90 },
  ]), { ok: true, via: 'fallback' });
  // Held/busy machine claims nothing.
  assert.deepEqual(slotAffinity(constraint,
    { machine: 'VM-1', held: true, flowProfiles: [{ accountRef: 'a@example.com', profileRef: 'sesi-a', credits: 90 }] },
    { creditsNeeded: 24, now }), { ok: false, reason: 'account_not_ready' });
  assert.match(fallbackLimitText, /mesin yang sama/);
  assert.match(fallbackLimitText, /mesin lain tidak dipakai/);
});

test('revoke stops reuse: tombstone checks, all-profile cleanup, PUT guard, auto-link', () => {
  const target = slot({ id: 'slot:t', platform: 'tiktok', accountRef: 'open-1' });
  const tombstones = slotTombstonesFor(target);
  assert.equal(isRevokedAccount(tombstones, 'tiktok', 'main', 'open-1'), true);
  assert.equal(isRevokedAccount(tombstones, 'tiktok', 'toko', 'open-1'), false,
    'TikTok tombstone is per business profile');
  assert.deepEqual(clearRevokedTombstones(tombstones, 'tiktok', 'main', 'open-1'),
    ['slot:t'], 'explicit re-bind clears identity tombstones, keeps slot id');

  const data = {
    profiles: [
      { id: 'main', tiktokAccountId: 'open-1' },
      { id: 'toko', tiktokAccountId: 'open-1' },
      { id: 'lain', tiktokAccountId: 'open-2' },
    ],
    drafts: [
      { profileId: 'main', tiktokAccountId: 'open-1', scheduledAt: nowIso, automatedAt: 1 },
      { profileId: 'toko', tiktokAccountId: 'open-1', scheduledAt: nowIso },
      { profileId: 'lain', tiktokAccountId: 'open-2', scheduledAt: nowIso },
    ],
    productionProfiles: [
      { accountId: 'open-1', enabled: true },
      { accountId: 'open-2', enabled: true },
    ],
  };
  const { data: cleaned, cleanup } = cleanLegacySourcesForRevokedSlot(data, target);
  assert.deepEqual(cleanup, { flowAccountsRemoved: 0, profilesUnlinked: 2, draftsParked: 2, productionProfilesDisabled: 1 });
  assert.equal(cleaned.profiles[2].tiktokAccountId, 'open-2');
  assert.equal(cleaned.productionProfiles[0].enabled, false);

  // Whole-workspace save cannot re-aim drafts/profiles/pool at revoked accounts.
  const flowTarget = slot({});
  const stored = { accountSlotTombstones: [...tombstones, ...slotTombstonesFor(flowTarget)] };
  const guarded = guardWorkspaceSlotFields(stored, {
    profiles: [{ id: 'main', tiktokAccountId: 'open-1' }],
    drafts: [{ profileId: 'toko', tiktokAccountId: 'open-1', scheduledAt: nowIso, automatedAt: 2 }],
    flowAccounts: [{ email: 'a@example.com' }, { email: 'b@example.com' }],
  }, 'BUSINESS');
  assert.equal(guarded.profiles?.[0].tiktokAccountId, undefined);
  assert.equal(guarded.drafts?.[0].tiktokAccountId, undefined);
  assert.equal(guarded.drafts?.[0].scheduledAt, undefined, 'parked, not re-aimed');
  assert.deepEqual((guarded.flowAccounts as { email: string }[]).map(item => item.email), ['b@example.com']);

  // Dashboard auto-link / PATCH link path refuses a revoked account.
  const workspace = {
    profile: { name: 'Toko', persona: 'SELLER' as const, category: '', address: '', hours: '' },
    drafts: [], profiles: [{ id: 'main', name: 'Toko', persona: 'SELLER' as const, category: '', address: '', hours: '' }],
    activeProfileId: 'main', accountSlotTombstones: tombstones,
  };
  assert.equal(tiktokLinkRevoked(workspace as never, 'open-1'), true);
  assert.equal(linkTikTok(workspace as never, 'open-1'), workspace, 'revoked link is a no-op');
  assert.match(revokeLimitText, /tidak logout dari Chrome connector/);
  assert.match(revokeLimitText, /pool lokalnya juga pada mode lama/);
  assert.match(revokeLimitText, /tidak dialihkan ke akun lama/);
});

test('sanitize: free-text secrets, projectUrl query, deep report/billing, old rows', () => {
  const secret = 'supersecretvalue1234567890';
  for (const raw of [
    `cookie=${secret}`, `session: ${secret}`, `token=${secret}`, `Bearer ${secret}`,
    `SAPISID=${secret}; HSID=${secret}`, `gagal https://flow.google.com/project/x?token=${secret}`,
    `api_key="${secret}"`, 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signaturepart',
  ]) {
    const clean = sanitizeFreeText(raw, 300) ?? '';
    assert.equal(clean.includes(secret), false, raw);
    assert.equal(clean.includes('eyJhbGci'), false, raw);
  }
  assert.match(sanitizeFreeText(`cookie=${secret}`) ?? '', new RegExp(SECRET_REDACTED.replace(/[[\]]/g, '\\$&')));
  assert.equal(sanitizeFreeText('Mesin VM-18-187-ubuntu melapor'), 'Mesin VM-18-187-ubuntu melapor');
  // Only a UUID project id is kept; a short opaque id is a secret shape.
  assert.equal(sanitizeFlowProjectUrl(`https://flow.google.com/project/123e4567-e89b-42d3-a456-426614174000?token=${secret}#frag`),
    'https://flow.google.com/project/123e4567-e89b-42d3-a456-426614174000');
  assert.equal(sanitizeFlowProjectUrl('https://flow.google.com/project/abc123'), undefined);
  assert.equal(sanitizeFlowProjectUrl('https://evil.example/project/abc'), undefined);
  assert.equal(sanitizeFlowProjectUrl(`https://user:${secret}@flow.google.com/project/abc`), undefined);

  const scrubbed = sanitizeSecretBearingValue({
    worker: { lastError: `token=${secret}`, handled: 3 },
    maintenance: { items: [{ label: 'Disk', note: `cookie=${secret}` }] },
    billing: { projectUrl: `https://flow.google.com/project/123e4567-e89b-42d3-a456-426614174000?token=${secret}`, charged: 24 },
    sessionToken: secret, profiles: [{ problem: `Bearer ${secret}` }],
  }) as Record<string, any>;
  assert.equal(JSON.stringify(scrubbed).includes(secret), false);
  assert.equal(scrubbed.billing.projectUrl, 'https://flow.google.com/project/123e4567-e89b-42d3-a456-426614174000');
  assert.equal(scrubbed.billing.charged, 24);
  assert.equal('sessionToken' in scrubbed, false);

  const resources = normalizeConnectorResources({
    held: true, reason: `token=${secret}`,
    reasons: [{ code: 'ram_low', label: `cookie=${secret}` }],
    checkedAt: 'bukan-tanggal',
  }, now);
  assert.equal(JSON.stringify(resources).includes(secret), false);
  assert.equal(resources?.checkedAt, null);
  assert.equal(resources?.stale, true, 'unreadable snapshot time is stale');
  const future = normalizeConnectorResources(
    { held: false, checkedAt: new Date(now + 60 * 60_000).toISOString() }, now);
  assert.equal(future?.stale, true, 'future snapshot is stale');
});

test('status siap is honest: disconnected, resting, held, busy, old balance, canPublish', () => {
  const report = (profile: Record<string, unknown>, over: Record<string, unknown> = {}) => ({
    machine: 'VM-1', reportedAt: now, fresh: true,
    profiles: [{ id: 'sesi-a', status: 'READY', account: 'a@example.com',
      accounts: [{ account: 'a@example.com', credits: 90, creditsReadAt: new Date(now).toISOString() }], ...profile }],
    worker: { renderer: true, busy: false }, ...over,
  });
  const statusOf = (reports: unknown[], slots = [slot({ profileRef: 'sesi-a' })]) =>
    combinedSlotStatus({ slots, planId: 'BUSINESS', reports: reports as never, now }).slots[0];

  assert.equal(statusOf([report({})]).status, 'siap');
  assert.equal(statusOf([report({ status: 'DISCONNECTED' })]).status, 'terputus');
  assert.equal(statusOf([report({ accounts: [{ account: 'a@example.com', credits: 90, resting: true }] })]).status,
    'sedang_istirahat');
  assert.equal(statusOf([report({ accounts: [{ account: 'a@example.com', credits: 90, restingUntil: now + 60_000 }] })]).status,
    'sedang_istirahat');
  assert.equal(statusOf([report({}, { resources: { held: true, reason: 'RAM penuh', checkedAt: nowIso } })]).status,
    'pekerjaan_ditahan');
  assert.equal(statusOf([report({}, { worker: { renderer: true, busy: true } })]).status, 'mesin_sibuk');
  assert.equal(statusOf([report({}, { worker: { renderer: false, busy: false } })]).status, 'terputus');
  assert.equal(statusOf([report({}, { reportedAt: now - 60 * 60_000 })]).status, 'kredit_belum_terbaca',
    'old balance memory is not live');
  assert.equal(statusOf([report({ accounts: [{ account: 'a@example.com', credits: -5, creditsReadAt: new Date(now).toISOString() }] })]).status, 'saldo_habis');
  // Bound window ordering: another window of the same account does not serve.
  assert.notEqual(statusOf([report({ id: 'sesi-b' })]).status, 'siap');
  assert.equal(slotStatusLabel.sedang_istirahat, 'Sedang diistirahatkan');

  const tiktok = combinedSlotStatus({
    slots: [slot({ id: 'slot:t', platform: 'tiktok', accountRef: 'open-1' })],
    planId: 'BUSINESS', reports: [report({})] as never, now,
    tiktokAccounts: [{ openId: 'open-1', username: 'toko', status: 'connected' }],
  });
  assert.equal(tiktok.slots[0].status, 'tidak_bisa_posting', 'canPublish undefined is not ready');
});

test('retention stale stamps, orphan slots, bind readiness', () => {
  const slots = [
    slot({ id: 's1', planRetained: true, planRetainedPlan: 'PRO', planRetainedLimit: 3 }),
    slot({ id: 's2', accountRef: 'b@example.com', active: false, planRetained: true, planRetainedPlan: 'BASIC', planRetainedLimit: 1 }),
    slot({ id: 's3', accountRef: 'c@example.com', active: false }),
    slot({ id: 's4', accountRef: 'd@example.com', active: false }),
  ];
  // PRO Flow limit is 3 (plans.ts), 4 slots held; mixed stale stamp beside a valid one clears.
  const read = withValidRetention(slots, 'PRO');
  assert.equal(read[0].planRetained, true, 'valid retained choice stands');
  assert.equal(read[1].planRetained, undefined, 'stale retained stamp cleared');
  const staged = withValidRetention(slots, 'FREE');
  assert.equal(staged.every(item => item.planRetained === undefined), true,
    'no choice valid under the new plan: all void');

  assert.deepEqual([...orphanSlotIds([slot({}), slot({ id: 's9', businessProfileId: 'hilang' })], ['main'])], ['s9']);

  const reports = [{
    machine: 'VM-1', reportedAt: now, fresh: true,
    profiles: [{ id: 'sesi-a', status: 'READY', account: 'a@example.com',
      accounts: [{ account: 'a@example.com', credits: 90, resting: true },
        { account: 'b@example.com', credits: 0 }] }],
  }];
  assert.deepEqual(resolveBind('flow', { accountRef: 'a@example.com' }, reports as never, []),
    { ok: false, code: 'bind_not_ready' }, 'resting account cannot bind');
  assert.deepEqual(resolveBind('flow', { accountRef: 'b@example.com' }, reports as never, []),
    { ok: false, code: 'bind_not_ready' }, 'empty balance cannot bind');
  assert.deepEqual(resolveBind('tiktok', { accountRef: 'open-1' }, [],
    [{ openId: 'open-1', status: 'connected' }]),
    { ok: false, code: 'bind_not_ready' }, 'unknown publish permission cannot bind');
  assert.equal(revokedAccountTombstone('flow', 'main', 'A@Example.com'),
    revokedAccountTombstone('flow', 'toko', 'a@example.com'), 'flow tombstone ignores profile');
});
