import assert from 'node:assert/strict';
import test from 'node:test';
import { createMaintenance } from '../connector/maintenance.mjs';
import { machineUpdateText } from '../src/components/pc-status';

test('subset update tidak dibuang saat maintenance penuh berjalan, dan update jalan duluan', async () => {
  const order: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const maintenance = createMaintenance({ checks: [
    { id: 'flow', label: 'Flow', run: async () => { order.push('flow'); await gate; return { state: 'ok', note: '' }; } },
    { id: 'update', label: 'Versi', run: async () => { order.push('update'); return { state: 'ok', note: '' }; } },
    { id: 'disk', label: 'Disk', run: async () => { order.push('disk'); return { state: 'ok', note: '' }; } },
  ] });
  const full = maintenance.run('jadwal');
  const subset = maintenance.run('resource-held', { only: ['disk', 'update'] });
  release();
  await full; await subset;
  assert.deepEqual(order.slice(0, 3), ['update', 'disk', 'flow']);
  assert.ok(order.filter(id => id === 'update').length >= 2, 'subset update tetap jalan sesudah run penuh');
});

test('panel menyebut alasan connector lama belum naik', () => {
  assert.match(machineUpdateText(null, 2026121803), /connector lama rilis 2026121803.*jangan restart berulang/);
  assert.equal(machineUpdateText(null, 2026121807), '');
  assert.match(machineUpdateText({ state: 'failed', note: 'cek versi ditolak server (HTTP 401)' }), /HTTP 401/);
});
