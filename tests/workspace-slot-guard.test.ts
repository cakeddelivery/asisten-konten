import assert from 'node:assert/strict';
import test from 'node:test';
import {
  activateSlot, chooseFlowSlot, guardWorkspaceSlotFields, legacySlotId,
  retentionValid, slotTombstonesFor, slotsOf, type AccountSlot,
} from '../src/lib/account-slots';
import { bindSlot, resolveBind, type ConnectorMachineReport } from '../src/lib/account-slot-status';
import { revokedAccountTombstone } from '../src/lib/account-slots';
import {
  cleanRevokedTargets, initialWorkspace, parseWorkspacePayload, stripSlotFields,
  tryParseWorkspacePayload, workspaceSchema, type WorkspaceData,
} from '../src/lib/workspace-data';

const now = '2026-12-16T03:35:00.000Z';
const slot = (id: string, accountRef: string, extra: Partial<AccountSlot> = {}): AccountSlot => ({
  id, platform: 'flow', label: accountRef, businessProfileId: 'main', accountRef,
  active: false, createdAt: now, updatedAt: now, ...extra,
});
const report = (machine: string, profileRef: string, account: string,
  extra: { fresh?: boolean; problem?: string } = {}): ConnectorMachineReport => ({
  machine, reportedAt: Date.now(), fresh: extra.fresh ?? true,
  profiles: [{ id: profileRef, status: 'READY', account,
    accounts: [{ account, credits: 50, creditsReadAt: new Date().toISOString(), problem: extra.problem }] }],
  worker: { renderer: true, busy: false },
});

test('PUT bypass: client slot/tombstone/plan fields are ignored, stored/server values win', () => {
  const storedSlot = slot('slot-real', 'real@example.com', { active: true, machine: 'VM-1', profileRef: 'sesi-a', credits: 50 });
  const stored = {
    plan: 'FREE' as const,
    accountSlots: [storedSlot],
    accountSlotTombstones: ['revoked:flow:abc'],
    flowAccounts: [{ email: 'real@example.com', credits: 50, updatedAt: now }],
  };
  const forged = {
    plan: 'BUSINESS' as const,
    profile: { name: 'Toko' },
    accountSlots: [slot('slot-forged', 'forged@example.com', {
      active: true, machine: 'VM-9', profileRef: 'sesi-z', credits: 999_999,
      allowFallback: true, planRetained: true,
    })],
    accountSlotTombstones: [] as string[],
    flowAccounts: [{ email: 'forged@example.com', credits: 999_999, updatedAt: now }],
  };
  const guarded = guardWorkspaceSlotFields(stored, forged, 'BUSINESS', { preserveLegacyFlowAccounts: true });
  assert.equal(guarded.plan, 'FREE', 'client cannot raise the plan');
  assert.deepEqual(guarded.accountSlots, [storedSlot], 'forged slot/accountRef/machine/credits dropped');
  assert.deepEqual(guarded.accountSlotTombstones, ['revoked:flow:abc'], 'tombstones cannot be cleared by the client');
  assert.deepEqual(guarded.flowAccounts, stored.flowAccounts, 'legacy pool is server-owned while slot control is on');
  assert.equal(guarded.profile.name, 'Toko', 'ordinary dashboard fields still save');

  // First save: nothing client-seeded survives; plan comes from the account.
  const first = guardWorkspaceSlotFields(undefined, forged, 'PRO', { preserveLegacyFlowAccounts: true });
  assert.equal(first.plan, 'PRO');
  assert.equal(first.accountSlots, undefined);
  assert.equal(first.accountSlotTombstones, undefined);
  assert.equal(first.flowAccounts, undefined);

  // Flag off: the manual legacy Flow pool edit keeps working.
  const legacy = guardWorkspaceSlotFields(stored, forged, 'FREE');
  assert.deepEqual(legacy.flowAccounts, forged.flowAccounts);
  assert.deepEqual(legacy.accountSlots, [storedSlot], 'slots stay server-owned even with the flag off');
});

test('bind: cross-platform, ambiguous multi-machine, stale/dead/problem profiles refused', () => {
  const tiktok = [{ openId: 'open-1', username: 'toko', status: 'connected' as const, canPublish: true }];
  // Flow slot + TikTok account, and the reverse.
  assert.deepEqual(resolveBind('flow', { accountRef: 'open-1' }, [], tiktok),
    { ok: false, code: 'bind_platform_mismatch' });
  assert.deepEqual(resolveBind('tiktok', { accountRef: 'a@example.com' },
    [report('VM-1', 'sesi-a', 'a@example.com')], tiktok),
    { ok: false, code: 'bind_platform_mismatch' });
  assert.deepEqual(resolveBind('tiktok', { accountRef: 'open-1', machine: 'VM-1' }, [], tiktok),
    { ok: false, code: 'bind_platform_mismatch' });

  // Same account on two machines: no silent first match.
  const twoMachines = [report('VM-1', 'sesi-a', 'a@example.com'), report('VM-2', 'sesi-a', 'a@example.com')];
  assert.deepEqual(resolveBind('flow', { accountRef: 'a@example.com' }, twoMachines, []),
    { ok: false, code: 'bind_ambiguous' });
  const picked = resolveBind('flow', { accountRef: 'a@example.com', machine: 'VM-2', profileRef: 'sesi-a' }, twoMachines, []);
  assert.equal(picked.ok, true);
  if (picked.ok) assert.equal(picked.bind.machine, 'VM-2');

  // Stale report, dead/unknown profile, gate/problem: refused.
  assert.deepEqual(resolveBind('flow', { accountRef: 'a@example.com' },
    [report('VM-1', 'sesi-a', 'a@example.com', { fresh: false })], []),
    { ok: false, code: 'bind_not_ready' });
  assert.deepEqual(resolveBind('flow', { accountRef: 'a@example.com' },
    [report('VM-1', '', 'a@example.com')], []),
    { ok: false, code: 'bind_not_ready' });
  assert.deepEqual(resolveBind('flow', { accountRef: 'a@example.com' },
    [report('VM-1', 'sesi-a', 'a@example.com', { problem: 'age_gate' })], []),
    { ok: false, code: 'bind_not_ready' });
  assert.deepEqual(resolveBind('tiktok', { accountRef: 'open-1' }, [],
    [{ openId: 'open-1', status: 'expired' }]),
    { ok: false, code: 'bind_not_ready' });
  const needsLogin: ConnectorMachineReport = {
    machine: 'VM-1', reportedAt: Date.parse(now), fresh: true,
    profiles: [{ id: 'sesi-a', status: 'NEEDS_LOGIN', account: 'a@example.com',
      accounts: [{ account: 'a@example.com', credits: 50 }] }],
  };
  assert.deepEqual(resolveBind('flow', { accountRef: 'a@example.com' }, [needsLogin], []),
    { ok: false, code: 'bind_not_ready' }, 'dead connector profile cannot bind');

  // Client handle is never stored; the server-detected one is.
  const bound = resolveBind('tiktok', { accountRef: 'open-1', handle: '@forged' }, [], tiktok);
  assert.equal(bound.ok, true);
  if (bound.ok) assert.equal(bound.bind.handle, '@toko');
});

test('bind: occupied slot is never silently re-bound; duplicate across profiles refused', () => {
  const occupied = slot('slot-1', 'a@example.com', { active: true });
  assert.deepEqual(bindSlot([occupied], 'slot-1', { accountRef: 'b@example.com' }),
    { ok: false, code: 'slot_already_bound' });
  const emptyOtherProfile = slot('slot-2', '', { accountRef: undefined, businessProfileId: 'toko' });
  assert.deepEqual(bindSlot([occupied, emptyOtherProfile], 'slot-2', { accountRef: 'A@example.com' }),
    { ok: false, code: 'duplicate_account' }, 'same account in another business profile is a duplicate');
});

test('revoked bound slot does not resurrect as legacy; explicit re-bind still works', () => {
  const bound = slot('slot:bound-1', 'a@example.com', { active: true, machine: 'VM-1', profileRef: 'sesi-a' });
  const data = {
    profiles: [{ id: 'main', name: 'Utama' }, { id: 'toko', name: 'Toko' }],
    activeProfileId: 'toko',
    flowAccounts: [{ email: 'a@example.com', credits: 50, updatedAt: now, status: 'CONNECTED' as const }],
    accountSlots: [] as AccountSlot[],
    accountSlotTombstones: slotTombstonesFor(bound),
  };
  assert.deepEqual(slotsOf(data), [], 'bound-then-revoked account stays revoked under any active profile');
  assert.ok(data.accountSlotTombstones.includes(legacySlotId('flow', 'a@example.com')));
  // Deliberate re-bind into a fresh empty slot is a stored slot: visible again.
  const rebound = slotsOf({ ...data, accountSlots: [slot('slot:new', 'a@example.com', { active: true })] });
  assert.deepEqual(rebound.map(item => item.id), ['slot:new']);

  const tiktokBound: AccountSlot = {
    id: 'slot:tt-1', platform: 'tiktok', label: 'TikTok', businessProfileId: 'toko',
    accountRef: 'open-toko', active: true, createdAt: now, updatedAt: now,
  };
  const tiktokData = {
    profiles: [{ id: 'toko', name: 'Toko', tiktokAccountId: 'open-toko' }],
    accountSlots: [] as AccountSlot[],
    accountSlotTombstones: slotTombstonesFor(tiktokBound),
  };
  assert.deepEqual(slotsOf(tiktokData), [], 'revoked bound TikTok slot does not resurrect');
});

test('staged downgrade: old retention choice is stale, explicit choice required again', () => {
  const slots = ['a', 'b', 'c', 'd', 'e'].map(id => slot(id, `${id}@example.com`, { active: id === 'a' }));
  // PRO (limit 3): retain a,b,c explicitly.
  const pro = activateSlot(slots, 'a', now, 'PRO', ['a', 'b', 'c']);
  assert.equal(pro.ok, true);
  if (!pro.ok) return;
  assert.equal(retentionValid(pro.slots[0], 'PRO'), true);
  // Downgrade to FREE (limit 1): the PRO choice must not carry over, even
  // for a slot that was retained, and slotsOf clears the stale flags.
  assert.deepEqual(activateSlot(pro.slots, 'a', now, 'FREE'), { ok: false, code: 'slot_limit_downgrade' });
  const read = slotsOf({ plan: 'FREE', accountSlots: pro.slots });
  assert.ok(read.every(item => item.planRetained === undefined), 'stale retention cleared on read');
  // Explicit new choice under FREE works and stamps FREE.
  const free = activateSlot(pro.slots, 'b', now, 'FREE', ['b']);
  assert.equal(free.ok, true);
  if (!free.ok) return;
  assert.equal(free.slots.find(item => item.id === 'b')?.planRetainedPlan, 'FREE');
  assert.equal(free.slots.find(item => item.id === 'a')?.active, false, 'non-retained slot deactivated');
  assert.deepEqual(activateSlot(free.slots, 'a', now, 'FREE'), { ok: false, code: 'slot_limit_downgrade' });
  // Unstamped legacy retention (pre-stamp data) is not honoured either.
  const unstamped = slots.map(item => ({ ...item, planRetained: true }));
  assert.deepEqual(activateSlot(unstamped, 'a', now, 'FREE'), { ok: false, code: 'slot_limit_downgrade' });
});

test('fallback never uses a non-retained or stale-retained slot', () => {
  const active = slot('a', 'a@example.com', { active: true, allowFallback: true, planRetained: true, planRetainedPlan: 'FREE', planRetainedLimit: 1 });
  const richNonRetained = slot('b', 'b@example.com', { planRetained: false, planRetainedPlan: 'FREE', planRetainedLimit: 1 });
  const choice = chooseFlowSlot([active, richNonRetained], 'main', 24,
    { a: 2, b: 500 }, { planId: 'FREE', platformSlotCount: 2 });
  assert.equal(choice.ok, false, 'rich non-retained fallback is refused');
  const staleActive = { ...active, planRetainedPlan: 'PRO' as const, planRetainedLimit: 3 };
  const stale = chooseFlowSlot([staleActive, richNonRetained], 'main', 24,
    { a: 500, b: 500 }, { planId: 'FREE', platformSlotCount: 2 });
  assert.equal(stale.ok, false);
  if (!stale.ok) assert.equal(stale.code, 'active_flow_slot_not_retained');
});

test('new legacy account never auto-activates over the stored choice', () => {
  const data = {
    profiles: [{ id: 'main', name: 'Utama' }],
    flowAccounts: [
      { email: 'old@example.com', credits: 1, updatedAt: now },
      { email: 'new@example.com', credits: 500, updatedAt: now, status: 'CONNECTED' as const },
    ],
  };
  // User deactivated everything: a rescan must not switch an account back on.
  const noneActive = slotsOf({ ...data, accountSlots: [slot('slot-1', 'old@example.com')] });
  assert.equal(noneActive.some(item => item.active), false);
  assert.equal(noneActive.find(item => item.accountRef === 'new@example.com')?.active, false);
  // User chose old: new legacy does not take over.
  const chosen = slotsOf({ ...data, accountSlots: [slot('slot-1', 'old@example.com', { active: true })] });
  assert.equal(chosen.find(item => item.active)?.accountRef, 'old@example.com');
  // First migration (no stored slots) still presents the connected account active.
  const migrated = slotsOf(data);
  assert.equal(migrated.find(item => item.active)?.accountRef, 'new@example.com');
});

test('same account across profiles is not duplicated or doubly active', () => {
  const stored = [
    slot('slot-1', 'a@example.com', { active: true }),
    slot('slot-2', 'a@example.com', { active: true, businessProfileId: 'toko' }),
  ];
  const read = slotsOf({ accountSlots: stored });
  assert.deepEqual(read.filter(item => item.active).map(item => item.id), ['slot-1']);
  // Legacy copy of an account stored under another profile is not duplicated.
  const merged = slotsOf({
    profiles: [{ id: 'toko', name: 'Toko' }],
    activeProfileId: 'toko',
    flowAccounts: [{ email: 'a@example.com', credits: 50, updatedAt: now }],
    accountSlots: [slot('slot-1', 'a@example.com', { active: true })],
  });
  assert.deepEqual(merged.map(item => item.id), ['slot-1']);
});


// --- Rollback/downgrade payload tolerance (review PR #59, Sedang 9) ---

test('workspace payload: old, new, and newer-than-this-build all load; corrupt core still rejected', () => {
  // Old payload: no slot fields at all.
  const old = parseWorkspacePayload(initialWorkspace);
  assert.equal(old.accountSlots, undefined);
  // New payload with valid slot metadata round-trips.
  const withSlots = {
    ...initialWorkspace,
    accountSlots: [slot('slot-1', 'a@example.com', { active: true })],
    accountSlotTombstones: ['revoked:flow:abc'],
  };
  assert.equal(parseWorkspacePayload(withSlots).accountSlots?.length, 1);
  // Newer payload: unknown fields (top-level and nested) are stripped, not fatal.
  const newer = {
    ...initialWorkspace,
    futureField: { anything: true },
    profile: { ...initialWorkspace.profile, futureProfileField: 'x' },
  };
  const loaded = parseWorkspacePayload(newer);
  assert.equal('futureField' in loaded, false);
  assert.equal(loaded.profile.name, initialWorkspace.profile.name);
  // Slot metadata this build cannot parse (future platform/shape): stripped,
  // core workspace still loads instead of becoming unreadable.
  const futureSlots = {
    ...initialWorkspace,
    accountSlots: [{ id: 'slot-x', platform: 'youtube', label: 'Y', businessProfileId: 'main',
      active: true, createdAt: now, updatedAt: now }],
    accountSlotTombstones: ['tombstone format masa depan!!'],
  };
  const downgraded = parseWorkspacePayload(futureSlots);
  assert.equal(downgraded.accountSlots, undefined);
  assert.equal(downgraded.accountSlotTombstones, undefined);
  assert.equal(downgraded.profile.name, initialWorkspace.profile.name);
  // Corrupt core data is still rejected, slot stripping or not.
  assert.equal(tryParseWorkspacePayload({ profile: null, drafts: [] }), null);
  assert.equal(tryParseWorkspacePayload({ ...futureSlots, profile: null }), null);
  assert.equal(workspaceSchema.safeParse(initialWorkspace).success, true);
});

test('stripSlotFields removes only slot metadata, for a deliberate downgrade', () => {
  const data = {
    ...initialWorkspace,
    accountSlots: [slot('slot-1', 'a@example.com')],
    accountSlotTombstones: ['revoked:flow:abc'],
    flowAccounts: [{ email: 'a@example.com', credits: 5, updatedAt: now }],
  };
  const stripped = stripSlotFields(data);
  assert.equal('accountSlots' in stripped, false);
  assert.equal('accountSlotTombstones' in stripped, false);
  assert.deepEqual(stripped.flowAccounts, data.flowAccounts, 'legacy pool survives the strip');
  assert.equal(data.accountSlots.length, 1, 'original untouched');
});

test('PUT cannot aim drafts/profiles/pool back at a revoked account', () => {
  const tombstones = [
    revokedAccountTombstone('tiktok', 'toko', 'open-toko'),
    revokedAccountTombstone('flow', 'main', 'rich@example.com'),
  ];
  const draft = {
    id: '11111111-1111-4111-8111-111111111111',
    brief: { title: 'T', persona: 'SELLER' as const, goal: 'G', audience: 'A', tone: 'ramah',
      duration: '15' as const, restrictions: 'tidak ada', cadence: 'harian', cta: 'Beli sekarang' },
    caption: 'halo', tiktokAccountId: 'open-toko', profileId: 'toko',
    scheduledAt: '2026-12-20T04:00:00.000Z', automatedAt: 123,
  };
  const data: WorkspaceData = {
    ...initialWorkspace,
    drafts: [draft, { ...draft, id: '22222222-2222-4222-8222-222222222222',
      tiktokAccountId: 'open-lain', profileId: 'toko' }],
    profiles: [{ id: 'toko', name: 'Toko', persona: 'SELLER', category: 'Kuliner',
      address: '', hours: '', tiktokAccountId: 'open-toko' }],
    flowAccounts: [
      { email: 'rich@example.com', credits: 500, updatedAt: now },
      { email: 'lain@example.com', credits: 5, updatedAt: now },
    ],
  };
  const cleaned = cleanRevokedTargets(data, tombstones);
  assert.deepEqual(
    [cleaned.draftsParked, cleaned.profilesUnlinked, cleaned.flowAccountsRemoved], [1, 1, 1]);
  const parked = cleaned.data.drafts[0];
  assert.equal(parked.tiktokAccountId, undefined);
  assert.equal(parked.scheduledAt, undefined, 'parked, not silently re-aimed at another account');
  assert.equal(parked.automatedAt, undefined);
  assert.equal(cleaned.data.drafts[1].tiktokAccountId, 'open-lain', 'other account untouched');
  assert.equal(cleaned.data.profiles?.[0].tiktokAccountId, undefined);
  assert.deepEqual(cleaned.data.flowAccounts?.map(item => item.email), ['lain@example.com']);
  // No tombstones: nothing changes.
  assert.equal(cleanRevokedTargets(data, undefined).data, data);
  assert.equal(cleanRevokedTargets(data, []).data, data);
});
