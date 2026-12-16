import assert from 'node:assert/strict';
import test from 'node:test';
import { attemptAccount, candidateMatchesSlot, chooseAccount, chooseSlotAccount, isExcludedAccount, parseExcludedAccounts, slotConstraintOf } from '../connector/account-pick.mjs';

const a = { profile: { id: 'sesi-a' }, account: 'a@example.com', authUser: 0, credits: 30 };
const b = { profile: { id: 'sesi-a' }, account: 'b@example.com', authUser: 1, credits: 25 };

test('a stale balance is read again before a job is trusted to an account', async () => {
  const remembered: Record<string, number> = {};
  const live: Record<string, number> = { 'a@example.com': 20, 'b@example.com': 25 };
  const chosen = await chooseAccount([a, b], 25, {
    use: async () => true,
    readLive: async (c: typeof a) => ({ account: c.account, credits: live[c.account] }),
    remember: (c: typeof a, credits: number) => { remembered[c.account] = credits; },
  });
  // a was remembered at 30 but holds 20 now: it cannot pay 25, so the next account takes the job.
  assert.equal(chosen?.account, 'b@example.com');
  assert.equal(chosen?.credits, 25);
  assert.deepEqual(remembered, { 'a@example.com': 20, 'b@example.com': 25 }, 'and the fresh balances are kept');
});

test('no account is chosen when none can pay now, and an unreachable or wrong account is skipped', async () => {
  const none = await chooseAccount([a, b], 30, {
    use: async () => true, readLive: async (c: typeof a) => ({ account: c.account, credits: 10 }), remember: () => {},
  });
  assert.equal(none, undefined);

  const skipped = await chooseAccount([a, b], 10, {
    use: async (c: typeof a) => c !== a,
    readLive: async () => ({ account: 'someone-else@example.com', credits: 99 }), remember: () => {},
  });
  assert.equal(skipped, undefined, 'a window showing another account is never rendered on');
});

test('an unreadable balance falls back to the remembered one (the renderer still checks before spending)', async () => {
  const chosen = await chooseAccount([a], 25, { use: async () => true, readLive: async () => { throw new Error('panel'); }, remember: () => {} });
  assert.equal(chosen?.account, 'a@example.com');
  assert.equal(chosen?.credits, 30);
});

// --- Slot fallback semantics (review PR #59, Tinggi 3/4) ---

const slotJob = {
  slotId: 'slot-active', slotAccountRef: 'active@example.com',
  slotMachine: 'VM-1', slotProfileRef: 'sesi-a', slotAllowFallback: true,
  slotFallbacks: [{ slotId: 'slot-fb', accountRef: 'fb@example.com', machine: 'VM-1', profileRef: 'sesi-b' }],
};
const activeCand = { profile: { id: 'sesi-a' }, account: 'active@example.com', authUser: 0, credits: 100 };
const fbCand = { profile: { id: 'sesi-b' }, account: 'fb@example.com', authUser: 0, credits: 100 };

function slotDeps(overrides: Record<string, unknown> = {}) {
  const used: string[] = [];
  return {
    used,
    readyFor: (slot: { accountRef: string }) =>
      slot.accountRef === 'active@example.com' ? [activeCand] : [fbCand],
    use: async (c: typeof activeCand) => { used.push(c.account); return true; },
    readLive: async (c: typeof activeCand) => ({ account: c.account, credits: 100 }),
    remember: () => {},
    ...overrides,
  };
}

test('slot constraint parses machine/profileRef bindings; fallbacks only when allowed', () => {
  const constraint = slotConstraintOf(slotJob);
  assert.equal(constraint?.active.machine, 'VM-1');
  assert.equal(constraint?.active.profileRef, 'sesi-a');
  assert.deepEqual(constraint?.fallbacks.map((f: { slotId: string; machine?: string; profileRef?: string }) => [f.slotId, f.machine, f.profileRef]),
    [['slot-fb', 'VM-1', 'sesi-b']]);
  assert.deepEqual(slotConstraintOf({ ...slotJob, slotAllowFallback: false })?.fallbacks, [],
    'no explicit allowance, no fallbacks, even if the list is present');
  assert.equal(slotConstraintOf({}), null, 'legacy job has no constraint');
  assert.equal(slotConstraintOf({ slotId: 'x' }), null);
});

test('candidate must match slot machine and profileRef when bound', () => {
  const slot = { accountRef: 'active@example.com', machine: 'VM-1', profileRef: 'session-a' };
  assert.equal(candidateMatchesSlot(activeCand, slot, 'VM-1'), true,
    'legacy session-a binding matches the sesi-a window');
  assert.equal(candidateMatchesSlot(activeCand, slot, 'VM-2'), false, 'wrong machine never serves');
  assert.equal(candidateMatchesSlot(activeCand, slot, ''), false, 'unknown machine fails closed');
  assert.equal(candidateMatchesSlot({ ...activeCand, profile: { id: 'sesi-b' } }, slot, 'VM-1'), false,
    'same account in the wrong window never serves');
  assert.equal(candidateMatchesSlot({ ...activeCand, account: 'other@example.com' }, slot, 'VM-1'), false);
  assert.equal(candidateMatchesSlot(activeCand, { accountRef: 'ACTIVE@example.com' }, 'VM-9'), true,
    'unbound slot only needs the account');
});

test('fallback is used only when the active live balance is proven insufficient', async () => {
  const constraint = slotConstraintOf(slotJob)!;
  const deps = slotDeps({
    readLive: async (c: typeof activeCand) =>
      ({ account: c.account, credits: c.account === 'active@example.com' ? 10 : 100 }),
  });
  const result = await chooseSlotAccount(constraint, 24, deps);
  assert.equal(result.found?.account, 'fb@example.com');
  assert.equal(result.found?.usedFallback, true);
  assert.equal(result.found?.slotId, 'slot-fb');
  assert.deepEqual(deps.used, ['active@example.com', 'fb@example.com'],
    'active was tried and read live before the fallback');
});

test('fallback is never used when the active account is not ready for any other reason', async () => {
  const constraint = slotConstraintOf(slotJob)!;
  const cases: [string, Record<string, unknown>][] = [
    ['not detected on this machine', { readyFor: (slot: { accountRef: string }) =>
      slot.accountRef === 'active@example.com' ? [] : [fbCand] }],
    ['unreachable / needs login / gate (use fails)', { use: async (c: typeof activeCand) =>
      c.account !== 'active@example.com' }],
    ['window shows another account', { readLive: async (c: typeof activeCand) =>
      ({ account: 'someone-else@example.com', credits: 100 }) }],
    ['balance unreadable and remembered balance does not cover', {
      readyFor: (slot: { accountRef: string }) =>
        slot.accountRef === 'active@example.com' ? [{ ...activeCand, credits: 5 }] : [fbCand],
      readLive: async () => { throw new Error('panel'); },
    }],
  ];
  for (const [name, overrides] of cases) {
    const deps = slotDeps(overrides);
    const result = await chooseSlotAccount(constraint, 24, deps);
    assert.equal(result.found, undefined, name);
    assert.equal(result.wait, 'active_flow_slot_not_ready', name);
    assert.ok(!deps.used.includes('fb@example.com'), name + ': fallback window never touched');
  }
});

test('active account with enough live balance renders; insufficient fallback parks as insufficient', async () => {
  const constraint = slotConstraintOf(slotJob)!;
  const enough = await chooseSlotAccount(constraint, 24, slotDeps());
  assert.equal(enough.found?.account, 'active@example.com');
  assert.equal(enough.found?.usedFallback, false);

  const bothLow = slotDeps({ readLive: async (c: typeof activeCand) => ({ account: c.account, credits: 10 }) });
  const parked = await chooseSlotAccount(constraint, 24, bothLow);
  assert.deepEqual([parked.found, parked.wait], [undefined, 'active_flow_slot_insufficient']);
});

test('attemptAccount reports the reason, distinguishing insufficient from unusable', async () => {
  const base = { use: async () => true, remember: () => {} };
  assert.equal((await attemptAccount(a, 25, { ...base,
    readLive: async () => ({ account: a.account, credits: 10 }) })).status, 'insufficient');
  assert.equal((await attemptAccount(a, 25, { ...base, use: async () => false,
    readLive: async () => ({ account: a.account, credits: 99 }) })).status, 'unusable');
  assert.equal((await attemptAccount(a, 25, { ...base,
    readLive: async () => { throw new Error('panel'); } })).status, 'unreadable');
});


// --- Revoked accounts stop the legacy pool too (review PR #59, Tinggi 2) ---

test('parseExcludedAccounts: shapes, envelopes, absent vs authoritatively empty', () => {
  assert.equal(parseExcludedAccounts({}), null, 'no field = no news, keep previous list');
  assert.equal(parseExcludedAccounts(null), null);
  assert.deepEqual([...parseExcludedAccounts({ excludedAccounts: [] })!], [],
    'empty list = authoritatively none (re-bind clears)');
  const parsed = parseExcludedAccounts({ job: { revokedAccountRefs: [
    'Rich@Example.com',
    { platform: 'flow', accountRef: 'a@example.com' },
    { platform: 'tiktok', username: '@toko' },
    { nonsense: true }, 42, '',
  ] } });
  assert.deepEqual([...parsed!].sort(), ['flow:a@example.com', 'rich@example.com', 'tiktok:toko']);
  assert.equal(isExcludedAccount('a@example.com', parsed, 'flow'), true);
  assert.equal(isExcludedAccount('toko', parsed, 'tiktok'), true);
  assert.equal(isExcludedAccount('other@example.com', parsed, 'flow'), false);
});

test('legacy pool never picks a revoked account, however rich', async () => {
  const used: string[] = [];
  const deps = {
    use: async (c: typeof a) => { used.push(c.account); return true; },
    readLive: async (c: typeof a) => ({ account: c.account, credits: c.credits }),
    remember: () => {},
  };
  const chosen = await chooseAccount([a, b], 10,
    { ...deps, excludedAccounts: [{ platform: 'flow', accountRef: 'a@example.com' }] });
  assert.equal(chosen?.account, 'b@example.com');
  assert.deepEqual(used, ['b@example.com'], 'revoked window never even moved onto');
  const none = await chooseAccount([a, b], 10,
    { ...deps, excludedAccounts: ['a@example.com', 'b@example.com'] });
  assert.equal(none, undefined, 'all revoked = no profile, not the richest revoked one');
  const flagged = await chooseAccount([{ ...a, revoked: true }, b], 10, deps);
  assert.equal(flagged?.account, 'b@example.com', 'candidate flagged revoked is skipped too');
});

test('slot job: revoked active parks untouched; revoked fallback is skipped', async () => {
  const constraint = slotConstraintOf({
    ...slotJob,
    excludedAccounts: [{ platform: 'flow', accountRef: 'active@example.com' }],
  })!;
  const deps = slotDeps();
  const parked = await chooseSlotAccount(constraint, 24, deps);
  assert.deepEqual([parked.found, parked.wait], [undefined, 'active_flow_slot_not_ready']);
  assert.deepEqual(deps.used, [], 'revoked active window never touched, no fallback');

  const fbRevoked = slotDeps({
    readLive: async (c: typeof activeCand) =>
      ({ account: c.account, credits: c.account === 'active@example.com' ? 10 : 100 }),
  });
  const result = await chooseSlotAccount(slotConstraintOf(slotJob)!, 24,
    { ...fbRevoked, excludedAccounts: ['fb@example.com'] });
  assert.deepEqual([result.found, result.wait], [undefined, 'active_flow_slot_insufficient'],
    'proven-insufficient active + revoked fallback parks instead of using it');
});
