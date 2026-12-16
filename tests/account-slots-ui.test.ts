import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canAddSlot, limitText, remainingSlots, slotScreenHref, slotScreenLabel,
  slotStatusLabel, slotStatusTone,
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

test('status wording and tones never hide a disconnected connector', () => {
  assert.equal(slotStatusLabel.terputus, 'Connector terputus');
  assert.equal(slotStatusTone.terputus, 'bad');
  assert.equal(slotStatusLabel.siap, 'Siap');
  assert.equal(slotStatusTone.siap, 'ok');
  assert.equal(slotStatusLabel.perlu_login, 'Perlu login');
});

test('screen links only exist for a known machine the viewer may open', () => {
  assert.equal(
    slotScreenHref({ platform: 'flow', liveMachine: 'VM-18-187-ubuntu' }, true),
    '/dashboard/layar?machine=VM-18-187-ubuntu&for=flow',
  );
  assert.equal(
    slotScreenHref({ platform: 'tiktok', machine: 'PC Toko' }, true),
    '/dashboard/layar?machine=PC%20Toko&for=tiktok',
  );
  assert.equal(slotScreenHref({ platform: 'flow' }, true), undefined);
  assert.equal(slotScreenHref({ platform: 'flow', machine: 'VM-1' }, false), undefined);
  assert.equal(slotScreenLabel('perlu_login'), 'Hubungkan ulang');
  assert.equal(slotScreenLabel('siap'), 'Buka layar');
});
