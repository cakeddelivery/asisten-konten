import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canAddSlot, fallbackControlVisible, fallbackLimitText, limitText, remainingSlots,
  revokeLimitText, slotCreditView, slotScreenHref, slotScreenLabel, slotStatusLabel,
  slotStatusTone,
} from '../src/lib/account-slot-ui';

test('slot limits show used, limit, and remaining in plain language', () => {
  assert.equal(remainingSlots({ used: 2, limit: 3 }), 1);
  assert.equal(remainingSlots({ used: 4, limit: 3 }), 0);
  assert.equal(remainingSlots({ used: 9, limit: null }), null);
  assert.equal(limitText('Flow', { used: 1, limit: 1 }), 'Flow: 1 dari 1 slot terpakai · sisa 0');
  assert.equal(limitText('Flow', { used: 9, limit: null }), 'Flow: 9 slot terpakai · tanpa batas paket');
  assert.equal(canAddSlot({ used: 1, limit: 1 }), false);
  assert.equal(canAddSlot({ used: 9, limit: null }), true);
});

test('status wording and tones never hide a disconnected connector or an empty balance', () => {
  assert.equal(slotStatusLabel.terputus, 'Connector terputus');
  assert.equal(slotStatusTone.terputus, 'bad');
  assert.equal(slotStatusLabel.siap, 'Siap');
  assert.equal(slotStatusTone.siap, 'ok');
  assert.equal(slotStatusLabel.perlu_login, 'Perlu login');
  assert.equal(slotStatusLabel.saldo_habis, 'Saldo habis');
  assert.equal(slotStatusTone.saldo_habis, 'bad');
  assert.equal(slotStatusLabel.saldo_menipis, 'Saldo menipis');
  assert.equal(slotStatusLabel.tidak_bisa_posting, 'Belum bisa posting');
  assert.notEqual(slotStatusLabel.tidak_ditampilkan, 'Connector terputus');
  assert.equal(slotStatusLabel.sedang_istirahat, 'Sedang diistirahatkan');
  assert.equal(slotStatusLabel.pekerjaan_ditahan, 'Pekerjaan ditahan mesin');
  assert.equal(slotStatusLabel.mesin_sibuk, 'Mesin sedang bekerja');
  assert.notEqual(slotStatusTone.sedang_istirahat, 'ok');
});

test('screen links only exist for a fresh machine with a screen that the viewer may open', () => {
  const machines = [
    { machine: 'VM-18-187-ubuntu', fresh: true, screen: true },
    { machine: 'PC Toko', fresh: true, screen: false },
    { machine: 'VM-lama', fresh: false, screen: true },
  ];
  assert.equal(
    slotScreenHref({ platform: 'flow', liveMachine: 'VM-18-187-ubuntu' }, true, machines),
    '/dashboard/layar?machine=VM-18-187-ubuntu&for=flow',
  );
  assert.equal(slotScreenHref({ platform: 'tiktok', machine: 'PC Toko' }, true, machines), undefined,
    'no screen feature, no link');
  assert.equal(slotScreenHref({ platform: 'flow', machine: 'VM-lama' }, true, machines), undefined,
    'stale machine, no link');
  assert.equal(slotScreenHref({ platform: 'flow', machine: 'VM-asing' }, true, machines), undefined,
    'unknown machine, no link');
  assert.equal(slotScreenHref({ platform: 'flow', machine: 'VM-18-187-ubuntu' }, true), undefined,
    'no machine evidence, no link');
  assert.equal(slotScreenHref({ platform: 'flow' }, true, machines), undefined);
  assert.equal(slotScreenHref({ platform: 'flow', machine: 'VM-18-187-ubuntu' }, false, machines), undefined);
  assert.equal(slotScreenLabel('perlu_login'), 'Hubungkan ulang');
  assert.equal(slotScreenLabel('siap'), 'Buka layar');
});

test('credit view never presents a stored balance as the current one', () => {
  assert.deepEqual(slotCreditView({ liveCredits: 42, credits: 50, creditsReadAt: 't-live' }),
    { kind: 'live', credits: 42, readAt: 't-live' });
  assert.deepEqual(slotCreditView({ liveCredits: null, credits: 50, creditsReadAt: 't-old' }),
    { kind: 'unread', lastKnown: 50, lastReadAt: 't-old' },
    'unreadable now: the stored number is only last known');
  assert.deepEqual(slotCreditView({ credits: 50, creditsReadAt: 't-old' }),
    { kind: 'last-known', credits: 50, readAt: 't-old' });
  assert.deepEqual(slotCreditView({ liveCredits: null }), { kind: 'unread', lastKnown: undefined, lastReadAt: undefined });
  assert.deepEqual(slotCreditView({}), { kind: 'none' });
});

test('fallback control belongs to the active Flow slot only', () => {
  assert.equal(fallbackControlVisible({ platform: 'flow', active: true }), true);
  assert.equal(fallbackControlVisible({ platform: 'flow', active: false }), false);
  assert.equal(fallbackControlVisible({ platform: 'tiktok', active: true }), false);
});

test('fallback and revoke wording state their limits honestly', () => {
  assert.match(fallbackLimitText, /mesin yang sama/);
  assert.match(fallbackLimitText, /mesin lain tidak dipakai/);
  assert.match(revokeLimitText, /tidak logout dari Chrome connector/);
  assert.match(revokeLimitText, /ditandai berhenti untuk ditinjau/);
  assert.match(revokeLimitText, /logout manual/);
});
