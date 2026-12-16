import assert from 'node:assert/strict';
import test from 'node:test';
import {
  activateSlot,
  addSlot,
  chooseFlowSlot,
  cleanLegacySourcesForRevokedSlot,
  normalizeSlots,
  removeSlot,
  slotLimit,
  slotTombstonesFor,
  slotsOf,
  syncTikTokProfileLink,
  type AccountSlot,
} from '../src/lib/account-slots';
import { workspaceSchema } from '../src/lib/workspace-data';

const now = '2026-12-16T03:35:00.000Z';
const flowSlot = (id: string, accountRef: string, extra: Partial<AccountSlot> = {}): AccountSlot => ({
  id,
  platform: 'flow',
  label: accountRef,
  businessProfileId: 'main',
  accountRef,
  active: false,
  createdAt: now,
  updatedAt: now,
  ...extra,
});

test('plan limits follow plans.ts: Flow pool and TikTok business profiles', () => {
  assert.equal(slotLimit('FREE', 'flow'), 1);
  assert.equal(slotLimit('BASIC', 'flow'), 1);
  assert.equal(slotLimit('PRO', 'flow'), 3);
  assert.equal(slotLimit('BUSINESS', 'flow'), Number.POSITIVE_INFINITY);
  assert.equal(slotLimit('FREE', 'tiktok'), 1);
  assert.equal(slotLimit('BASIC', 'tiktok'), 2);
  assert.equal(slotLimit('PRO', 'tiktok'), 5);
  assert.equal(slotLimit('BUSINESS', 'tiktok'), 15);
  assert.equal(slotLimit(undefined, 'flow'), 1, 'unknown plan falls back to Free');
});

test('legacy workspace migrates on read without dropping Flow or TikTok accounts', () => {
  const slots = slotsOf({
    activeProfileId: 'toko',
    profiles: [
      { id: 'main', name: 'Utama' },
      { id: 'toko', name: 'Toko', tiktokAccountId: 'open-toko' },
    ],
    flowAccounts: [
      { email: 'a@example.com', credits: 2, updatedAt: now, status: 'REAUTH_REQUIRED' },
      { email: 'b@example.com', credits: 50, updatedAt: now, sessionId: 'B', status: 'CONNECTED' },
    ],
  });
  assert.equal(slots.length, 3);
  const flow = slots.filter(slot => slot.platform === 'flow');
  assert.deepEqual(flow.map(slot => slot.accountRef), ['a@example.com', 'b@example.com']);
  assert.equal(flow.find(slot => slot.active)?.accountRef, 'b@example.com', 'connected account starts active');
  assert.equal(flow[0].lastErrorCode, 'reauth_required');
  assert.equal(flow[1].credits, 50);
  assert.equal(flow[1].allowFallback, false, 'fallback is off by default');
  const tiktok = slots.find(slot => slot.platform === 'tiktok');
  assert.equal(tiktok?.businessProfileId, 'toko');
  assert.equal(tiktok?.accountRef, 'open-toko');
  assert.equal(tiktok?.active, true);
});

test('stored slots merge with legacy data and normalize to one active per group', () => {
  const slots = slotsOf({
    flowAccounts: [{ email: 'legacy@example.com', credits: 99, updatedAt: now }],
    accountSlots: [
      flowSlot('flow-1', 'one@example.com', { active: true }),
      flowSlot('flow-2', 'two@example.com', { active: true }),
      flowSlot('flow-3', 'three@example.com', { active: true, businessProfileId: 'toko' }),
    ],
  });
  assert.equal(slots.some(slot => slot.accountRef === 'legacy@example.com'), true, 'legacy account found later is not lost');
  assert.deepEqual(slots.filter(slot => slot.active).map(slot => slot.id), ['flow-1', 'flow-3']);
});

test('addSlot enforces plan limit, duplicates, and one TikTok slot per business profile', () => {
  const one = addSlot([], flowSlot('flow-1', 'one@example.com', { active: true }), 'FREE');
  assert.equal(one.ok, true);
  if (!one.ok) return;
  assert.deepEqual(addSlot(one.slots, flowSlot('flow-2', 'two@example.com'), 'FREE'),
    { ok: false, code: 'slot_limit' });
  assert.deepEqual(addSlot(one.slots, flowSlot('flow-1', 'other@example.com'), 'PRO'),
    { ok: false, code: 'duplicate_slot' });
  assert.deepEqual(addSlot(one.slots, flowSlot('flow-2', 'ONE@example.com'), 'PRO'),
    { ok: false, code: 'duplicate_account' });

  const tiktok: AccountSlot = {
    id: 'tiktok-1', platform: 'tiktok', label: 'TikTok utama', businessProfileId: 'main',
    accountRef: 'open-1', active: true, createdAt: now, updatedAt: now,
  };
  const withTikTok = addSlot([], tiktok, 'PRO');
  assert.equal(withTikTok.ok, true);
  if (!withTikTok.ok) return;
  assert.deepEqual(addSlot(withTikTok.slots, { ...tiktok, id: 'tiktok-2', accountRef: 'open-2' }, 'PRO'),
    { ok: false, code: 'tiktok_profile_occupied' });
});

test('activateSlot switches only its platform/profile group; removeSlot reports missing ids', () => {
  const slots = normalizeSlots([
    flowSlot('flow-1', 'one@example.com', { active: true }),
    flowSlot('flow-2', 'two@example.com'),
    flowSlot('flow-3', 'three@example.com', { active: true, businessProfileId: 'toko' }),
  ]);
  const switched = activateSlot(slots, 'flow-2', now);
  assert.equal(switched.ok, true);
  if (!switched.ok) return;
  assert.deepEqual(switched.slots.filter(slot => slot.active).map(slot => slot.id), ['flow-2', 'flow-3']);
  assert.deepEqual(activateSlot(slots, 'missing'), { ok: false, code: 'slot_not_found' });
  assert.deepEqual(removeSlot(slots, 'missing'), { ok: false, code: 'slot_not_found' });
  const removed = removeSlot(slots, 'flow-1');
  assert.equal(removed.ok, true);
  if (removed.ok) assert.equal(removed.slots.some(slot => slot.id === 'flow-1'), false);
});

test('active Flow account only by default; fallback needs explicit opt-in and is reported', () => {
  const slots = [
    flowSlot('flow-1', 'one@example.com', { active: true }),
    flowSlot('flow-2', 'two@example.com'),
  ];
  assert.deepEqual(chooseFlowSlot(slots, 'main', 24, { 'flow-1': 50, 'flow-2': 50 }),
    { ok: true, slot: { ...slots[0], allowFallback: false }, usedFallback: false });
  const blocked = chooseFlowSlot(slots, 'main', 24, { 'flow-1': 2, 'flow-2': 50 });
  assert.equal(blocked.ok, false);
  if (!blocked.ok) {
    assert.equal(blocked.code, 'active_flow_slot_insufficient');
    assert.equal(blocked.slot?.id, 'flow-1', 'no silent move to the richer account');
  }
  const optedIn = [{ ...slots[0], allowFallback: true }, slots[1]];
  const fallback = chooseFlowSlot(optedIn, 'main', 24, { 'flow-1': 2, 'flow-2': 50 });
  assert.equal(fallback.ok, true);
  if (fallback.ok) {
    assert.equal(fallback.slot.id, 'flow-2');
    assert.equal(fallback.usedFallback, true, 'caller must record the account actually used');
  }
  assert.equal(chooseFlowSlot(optedIn, 'main', 24, { 'flow-1': null, 'flow-2': undefined }).ok, false,
    'unknown balances never qualify a fallback');
  assert.deepEqual(chooseFlowSlot([], 'main', 24, {}),
    { ok: false, code: 'no_active_flow_slot', neededCredits: 24 });
});

test('workspace schema accepts slots, rejects cookie fields and multiple active slots', () => {
  const base = {
    profile: { name: 'Toko', persona: 'SELLER', category: 'Kuliner', address: '', hours: '' },
    drafts: [],
  };
  const valid = workspaceSchema.safeParse({
    ...base,
    accountSlots: [flowSlot('flow-1', 'one@example.com', { active: true })],
  });
  assert.equal(valid.success, true);

  const withCookie = workspaceSchema.safeParse({
    ...base,
    accountSlots: [{ ...flowSlot('flow-1', 'one@example.com', { active: true }), cookie: 'secret' }],
  });
  assert.equal(withCookie.success, false, 'strict slot schema has no place for a cookie/session value');

  const twoActive = workspaceSchema.safeParse({
    ...base,
    accountSlots: [
      flowSlot('flow-1', 'one@example.com', { active: true }),
      flowSlot('flow-2', 'two@example.com', { active: true }),
    ],
  });
  assert.equal(twoActive.success, false);
});

test('revoking a Flow slot removes it from the legacy pool and tombstone blocks resurrection', () => {
  const target = flowSlot('slot:1', 'a@example.com', { active: true });
  const data = {
    flowAccounts: [
      { email: 'A@example.com', credits: 50, updatedAt: now, status: 'CONNECTED' as const },
      { email: 'b@example.com', credits: 50, updatedAt: now, status: 'CONNECTED' as const },
    ],
    accountSlots: [target],
    accountSlotTombstones: slotTombstonesFor(target),
  };
  const { data: cleaned, cleanup } = cleanLegacySourcesForRevokedSlot(data, target);
  assert.equal(cleanup.flowAccountsRemoved, 1);
  assert.deepEqual(cleaned.flowAccounts?.map(account => account.email), ['b@example.com']);
  // Even if a connector rescan re-lists the account in flowAccounts, the
  // tombstone keeps it out of the slot list.
  const rescanned = { ...cleaned, accountSlots: [], flowAccounts: data.flowAccounts };
  assert.equal(slotsOf(rescanned).some(slot => slot.accountRef === 'a@example.com'), false);
  assert.equal(slotsOf(rescanned).some(slot => slot.accountRef === 'b@example.com'), true);
});

test('revoking a TikTok slot unlinks every profile and parks every draft aimed at it', () => {
  const target: AccountSlot = {
    id: 'slot:t', platform: 'tiktok', label: 'TikTok toko', businessProfileId: 'toko',
    accountRef: 'open-1', active: true, createdAt: now, updatedAt: now,
  };
  const data = {
    profiles: [
      { id: 'main', name: 'Utama', tiktokAccountId: 'open-1' },
      { id: 'toko', name: 'Toko', tiktokAccountId: 'open-1' },
    ],
    drafts: [
      { id: 'd1', profileId: 'toko', tiktokAccountId: 'open-1', scheduledAt: now, automatedAt: 1 },
      { id: 'd2', profileId: 'toko', tiktokAccountId: 'open-2', scheduledAt: now },
      { id: 'd3', profileId: 'main', tiktokAccountId: 'open-1', scheduledAt: now },
    ],
  };
  const { data: cleaned, cleanup } = cleanLegacySourcesForRevokedSlot(data, target);
  assert.deepEqual(cleanup, { flowAccountsRemoved: 0, profilesUnlinked: 2, draftsParked: 2, productionProfilesDisabled: 0 });
  assert.equal(cleaned.profiles?.[1].tiktokAccountId, undefined, 'own profile unlinked');
  assert.equal(cleaned.profiles?.[0].tiktokAccountId, undefined, 'other profile to same account unlinked too');
  const parked = cleaned.drafts?.[0] as Record<string, unknown>;
  assert.equal(parked.tiktokAccountId, undefined);
  assert.equal(parked.scheduledAt, undefined, 'parked, not silently re-aimed at another account');
  assert.equal(parked.automatedAt, undefined, 'schema: autopilot stamp needs a schedule');
  assert.equal(cleaned.drafts?.[1].tiktokAccountId, 'open-2');
  assert.equal(cleaned.drafts?.[2].tiktokAccountId, undefined, 'other profile draft to same account parked too');
  // Tombstone: the legacy TikTok slot for toko does not resurrect.
  const after = slotsOf({ ...cleaned, accountSlots: [], accountSlotTombstones: slotTombstonesFor(target) });
  assert.equal(after.some(slot => slot.platform === 'tiktok' && slot.businessProfileId === 'toko'), false);
});

test('syncTikTokProfileLink aims new content at the active slot account and clears honestly', () => {
  const data = { profiles: [{ id: 'main', name: 'Utama' }, { id: 'toko', name: 'Toko', tiktokAccountId: 'open-old' }] };
  const linked = syncTikTokProfileLink(data, 'toko', 'open-new');
  assert.equal(linked.profiles[1].tiktokAccountId, 'open-new');
  assert.equal(linked.profiles[0].tiktokAccountId, undefined);
  const cleared = syncTikTokProfileLink(linked, 'toko', undefined);
  assert.equal(cleared.profiles[1].tiktokAccountId, undefined);
  assert.equal(syncTikTokProfileLink(data, 'tidak-ada', 'open-x'), data, 'unknown profile left alone');
});
