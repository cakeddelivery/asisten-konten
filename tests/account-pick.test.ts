import assert from 'node:assert/strict';
import test from 'node:test';
import { chooseAccount } from '../connector/account-pick.mjs';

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
