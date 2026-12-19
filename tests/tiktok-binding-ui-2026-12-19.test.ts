import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { tiktokAccountsForProfile, tiktokAccountOwnerProfileId } from '../src/lib/tiktok-profile-accounts';
import { linkTikTok, profilesOf } from '../src/lib/profiles';
import { combinedSlotStatus } from '../src/lib/account-slot-status';
import { workspaceSchema } from '../src/lib/workspace-data';

// Audit UI 2026-12-19: dropdown "Akun aktif" dan Akun Terhubung menampilkan
// akun profil lain di kedua profil (Diana melihat @lamonganasli, ASIKO
// melihat @diana.livina), dan slot ASIKO berstatus Siap tetapi detailnya
// "Mesin belum diketahui" + disuruh menghubungkan lagi.

const profiles = [
  { id: 'diana', tiktokAccountId: 'browser:diana.livina', tiktokUsername: 'diana.livina' },
  { id: 'asiko', tiktokAccountId: 'browser:lamonganasli', tiktokUsername: 'lamonganasli' },
];
const accounts = [
  { openId: 'browser:diana.livina', username: 'diana.livina' },
  { openId: 'oauth-lamongan', username: 'lamonganasli' },
  { openId: 'browser:baru', username: 'akun.baru' },
];

test('dropdown hanya akun profil aktif, dua arah', () => {
  assert.deepEqual(
    tiktokAccountsForProfile(accounts, profiles, 'diana').map(item => item.username),
    ['diana.livina']);
  // OAuth id with the bound username is the same account; Diana's is hidden.
  assert.deepEqual(
    tiktokAccountsForProfile(accounts, profiles, 'asiko').map(item => item.username),
    ['lamonganasli']);
});

test('profil belum terikat hanya melihat akun yang belum dimiliki profil lain', () => {
  const unlinked = [...profiles, { id: 'baru' }];
  assert.deepEqual(
    tiktokAccountsForProfile(accounts, unlinked, 'baru').map(item => item.username),
    ['akun.baru']);
  assert.equal(tiktokAccountOwnerProfileId(profiles, accounts[1]), 'asiko');
});

test('linkTikTok menolak merebut akun profil lain', () => {
  const data = workspaceSchema.parse({
    profile: { name: 'Diana', persona: 'AFFILIATOR', category: 'Fashion', address: '', hours: '' },
    plan: 'BUSINESS', activeProfileId: 'diana', drafts: [],
    profiles: [
      { id: 'diana', name: 'Diana', persona: 'AFFILIATOR', category: 'Fashion', address: '', hours: '', tiktokAccountId: 'browser:diana.livina', tiktokUsername: 'diana.livina' },
      { id: 'asiko', name: 'ASIKO', persona: 'SERVICE', category: 'Jasa', address: '', hours: '', tiktokAccountId: 'browser:lamonganasli', tiktokUsername: 'lamonganasli' },
    ],
  });
  const stolen = linkTikTok(data, 'oauth-lamongan', 'lamonganasli', 'diana');
  assert.equal(stolen, data, 'link akun profil lain adalah no-op');
  assert.equal(profilesOf(stolen).find(item => item.id === 'asiko')!.tiktokUsername, 'lamonganasli');
  assert.equal(profilesOf(stolen).find(item => item.id === 'diana')!.tiktokUsername, 'diana.livina');
});

test('slot OAuth Siap konsisten: catatan izin posting, tanpa mesin connector', () => {
  const view = combinedSlotStatus({
    planId: 'BUSINESS', reports: [], now: Date.now(),
    slots: [{
      id: 'slot:1', platform: 'tiktok', label: 'TikTok ASIKO', businessProfileId: 'asiko',
      accountRef: 'oauth-lamongan', handle: '@lamonganasli', active: true,
      allowFallback: false, createdAt: '2026-12-19T00:00:00.000Z', updatedAt: '2026-12-19T00:00:00.000Z',
    } as never],
    tiktokAccounts: [{ openId: 'oauth-lamongan', username: 'lamonganasli', status: 'connected', canPublish: true }],
  });
  assert.equal(view.slots[0].status, 'siap');
  assert.match(view.slots[0].note ?? '', /izin posting terverifikasi; mesin connector tidak diperlukan/);
});

test('UI/API memakai filter profil aktif', () => {
  const workspace = readFileSync('src/components/workspace.tsx', 'utf8');
  assert.match(workspace, /tiktokAccountsForProfile\(tiktokAccounts \?\? \[\], demo\.profiles/);
  assert.doesNotMatch(workspace, /\{tiktokAccounts!\.map/);
  const route = readFileSync('src/app/api/account-slots/route.ts', 'utf8');
  assert.match(route, /slots: combined\.slots\.filter\(slot => slot\.businessProfileId === activeId\)/);
  assert.match(route, /liveTikTokAccounts: combined\.liveTikTokAccounts\.filter/);
  const slots = readFileSync('src/components/account-slots.tsx', 'utf8');
  assert.match(slots, /visibleSlots/);
  assert.match(slots, /Siap posting untuk profil ini/);
  const profilesRoute = readFileSync('src/app/api/profiles/route.ts', 'utf8');
  assert.match(profilesRoute, /tiktok_other_profile/);
});
