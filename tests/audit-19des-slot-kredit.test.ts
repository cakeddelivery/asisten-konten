import assert from 'node:assert/strict';
import test from 'node:test';
import type { AccountSlot } from '../src/lib/account-slots';
import { combinedSlotStatus, resolveBind, tiktokHolderWindows } from '../src/lib/account-slot-status';
import { flowCreditSummary } from '../src/lib/flow-credit-summary';
import { creditsOf } from '../src/lib/production-health-server';
import { capabilitySummary, flowAccountsOf } from '../src/components/pc-status';

// Audit 2026-12-19, two contradictions:
// 1. Diana's TikTok slot read "perlu dihubungkan ulang / belum terdeteksi"
//    while the same @diana.livina read Terhubung elsewhere.
// 2. Flow credit numbers disagreed between Beranda, CCTV and Settings.

const now = Date.parse('2026-12-19T02:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();
const slot = (over: Partial<AccountSlot>): AccountSlot => ({
  id: 'slot:t', platform: 'tiktok', label: 'TikTok Diana',
  businessProfileId: 'diana', accountRef: 'browser:diana.livina',
  handle: '@diana.livina', active: true, allowFallback: false,
  createdAt: iso(now), updatedAt: iso(now), ...over,
});
const dianaBrowser = [{ openId: 'browser:diana.livina', username: 'diana.livina',
  status: 'connected' as const, canPublish: true, browser: true }];

test('slot TikTok: holder in the top-level tiktok list counts (Terhubung = siap)', () => {
  // The connector's canonical browser-account list is report.tiktok[];
  // profiles[].tiktok may be absent. Status used to look only there.
  const reports = [{
    machine: 'VM-18-187-ubuntu', reportedAt: now, fresh: true,
    profiles: [{ id: 'sesi-a', status: 'READY', account: 'a@example.com', accounts: [] }],
    tiktok: [{ profileId: 'sesi-a', username: 'diana.livina' }],
    worker: { renderer: true, busy: false },
  }];
  const view = combinedSlotStatus({
    slots: [slot({})], planId: 'BUSINESS', now,
    reports: reports as never, tiktokAccounts: dianaBrowser,
  }).slots[0];
  assert.equal(view.status, 'siap');
  assert.equal(view.liveMachine, 'VM-18-187-ubuntu');
  assert.equal(view.liveProfileRef, 'sesi-a');
  // Bind counts the same holder: exactly one window, not two, when the
  // same window is also named in profiles[].tiktok.
  const both = [{ ...reports[0],
    profiles: [{ id: 'sesi-a', status: 'READY', tiktok: { username: 'diana.livina' } }] }];
  assert.equal(tiktokHolderWindows(both as never, 'diana.livina').length, 1);
  assert.equal(resolveBind('tiktok', { accountRef: 'browser:diana.livina' },
    reports as never, dianaBrowser, now).ok, true);
});

test('slot TikTok: same username under the other id is the same account, never a foreign link', () => {
  const holderReport = [{
    machine: 'VM-1', reportedAt: now, fresh: true, profiles: [],
    tiktok: [{ profileId: 'sesi-a', username: 'diana.livina' }],
    worker: { renderer: true, busy: false },
  }];
  // Slot bound to the OAuth id (expired), browser window connected.
  const oauthSlot = combinedSlotStatus({
    slots: [slot({ accountRef: 'oauth-open-id' })], planId: 'BUSINESS', now,
    reports: holderReport as never,
    tiktokAccounts: [
      { openId: 'oauth-open-id', username: 'diana.livina', status: 'expired', canPublish: false },
      ...dianaBrowser,
    ],
  }).slots[0];
  assert.equal(oauthSlot.status, 'siap');
  assert.equal(oauthSlot.accountRef, 'oauth-open-id', 'status never rewrites the binding');

  // Slot bound to browser: id, OAuth connected with publish scope, no window.
  const browserSlot = combinedSlotStatus({
    slots: [slot({})], planId: 'BUSINESS', now, reports: [],
    tiktokAccounts: [
      { openId: 'browser:diana.livina', username: 'diana.livina', status: 'expired', canPublish: true, browser: true },
      { openId: 'oauth-open-id', username: 'diana.livina', status: 'connected', canPublish: true },
    ],
  }).slots[0];
  assert.equal(browserSlot.status, 'siap', 'OAuth publish scope needs no connector window');

  // A different username connected must never satisfy Diana's slot.
  const foreign = combinedSlotStatus({
    slots: [slot({})], planId: 'BUSINESS', now, reports: holderReport as never,
    tiktokAccounts: [
      { openId: 'browser:diana.livina', username: 'diana.livina', status: 'expired', canPublish: true, browser: true },
      { openId: 'browser:lamonganasli', username: 'lamonganasli', status: 'connected', canPublish: true, browser: true },
    ],
  }).slots[0];
  assert.equal(foreign.status, 'kedaluwarsa');
});

test('slot TikTok: connected but no fresh window is terputus, not perlu dihubungkan ulang', () => {
  const view = combinedSlotStatus({
    slots: [slot({})], planId: 'BUSINESS', now, reports: [],
    tiktokAccounts: dianaBrowser,
  }).slots[0];
  assert.equal(view.status, 'terputus');
  assert.match(view.note ?? '', /terhubung, tetapi belum terdeteksi di jendela connector yang melapor segar/);
});

test('kredit Flow: satu predikat untuk Beranda/CCTV/Settings/server', () => {
  const freshRead = iso(now - 60_000);
  const profiles = [
    // Fresh VPS window: ready account + resting account + unread account.
    { id: 'vps-1', status: 'READY', fresh: true, machine: 'VM-1', account: 'siap@example.com',
      accounts: [
        { account: 'siap@example.com', credits: 100, creditsReadAt: freshRead, scanState: 'ready' },
        { account: 'istirahat@example.com', credits: 50, creditsReadAt: freshRead, scanState: 'ready', resting: true },
        { account: 'basi@example.com', credits: 999, creditsReadAt: iso(now - 3_600_000), scanState: 'ready' },
        { account: 'habis@example.com', credits: 0, creditsReadAt: freshRead, scanState: 'ready' },
      ] },
    // Same ready account again on the PC window with an older read, plus a
    // legacy window naming only its active account with no read time.
    { id: 'pc-1', status: 'READY', fresh: true, machine: 'PC', account: 'siap@example.com',
      accounts: [{ account: 'SIAP@example.com', credits: 80, creditsReadAt: iso(now - 600_000), scanState: 'ready' }] },
    { id: 'pc-2', status: 'READY', fresh: true, machine: 'PC', account: 'legacy@example.com', credits: 500 },
    // Stale machine: must not inflate anything.
    { id: 'lama-1', status: 'READY', fresh: false, machine: 'VM-lama', account: 'siap@example.com',
      accounts: [{ account: 'siap@example.com', credits: 777, creditsReadAt: freshRead, scanState: 'ready' },
        { account: 'hantu@example.com', credits: 777, creditsReadAt: freshRead, scanState: 'ready' }] },
    // Login-placeholder window: not an account.
    { id: 'pc-3', status: 'NEEDS_LOGIN', fresh: true, machine: 'PC', credits: null },
  ];
  const summary = flowCreditSummary(profiles as never, now);
  assert.equal(summary.total, 5, 'deduped, stale machine and placeholder excluded');
  assert.equal(summary.readyCredit, 1);
  assert.equal(summary.blockedCredit, 1);
  assert.equal(summary.zeroCredit, 1);
  assert.equal(summary.unread, 2, 'stale read and legacy no-read-time are belum terbaca');
  assert.equal(summary.freshCreditsTotal, 150, 'only fresh balances sum; 999/500/777 never add up');
  assert.equal(summary.accounts.find(item => item.account === 'siap@example.com')?.credits, 100,
    'newest fresh read wins over duplicate windows');

  // Server blocker input is the same deduped list.
  assert.deepEqual(
    [...(creditsOf({ profiles } as never, now) ?? [])].sort((a, b) => (a ?? -1) - (b ?? -1)),
    [null, null, 0, 50, 100]);

  // Beranda/CCTV pill text carries the same numbers.
  const credit = capabilitySummary({ profiles, machines: [], queue: [] } as never, now)
    .find(item => item.key === 'credit');
  assert.match(credit?.text ?? '', /1 dari 5 akun di mesin segar siap render/);
  assert.match(credit?.text ?? '', /1 punya kredit segar tapi istirahat/);
  assert.match(credit?.text ?? '', /1 saldo segar habis/);
  assert.match(credit?.text ?? '', /2 saldo belum terbaca segar/);

  // Settings list: one row per account (placeholder window still shown as
  // a window needing login, stale duplicate does not replace the fresh row).
  const rows = flowAccountsOf({ profiles } as never);
  assert.equal(rows.filter(row => row.account.toLowerCase() === 'siap@example.com').length, 1);
  assert.equal(rows.find(row => row.account === 'siap@example.com')?.credits, 100);
  const ghost = rows.find(row => row.account === 'hantu@example.com');
  assert.equal(ghost?.stale, true, 'stale-only account stays visible but labelled basi');
  assert.match(ghost?.note ?? '', /laporan mesin basi/);
  assert.equal(summary.accounts.some(item => item.account === 'hantu@example.com'), false,
    'but it never enters the counts');
});
