import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { higherPriorityMachine, machineReadyForRender, type ConnectorMachineReport } from '../src/lib/connector-machine-priority';
import { freshMachinesOf, warnReasonText } from '../src/components/pc-status';
import { failName } from '../src/lib/fail-code';

const PC = 'DESKTOP-TU2JAL8';
const VPS = 'VM-18-187-ubuntu';
const env = { ASIKO_CONNECTOR_MACHINE_PRIORITY: `${PC},${VPS}` };
const pc = (account: Record<string, unknown>, worker: Record<string, unknown> = {}): ConnectorMachineReport => ({
  machine: PC, fresh: true,
  worker: { running: true, configured: true, renderer: true, busy: false, ...worker },
  profiles: [{ id: 'pc-1', status: 'OPEN', account: 'flow.pc@gmail.com',
    accounts: [{ account: 'flow.pc@gmail.com', credits: 100, ...account }] }],
});

test('PC with stale/missing ISO balance read never blocks VPS fallback', () => {
  const stale = pc({ creditsReadAt: new Date(Date.now() - 60 * 60_000).toISOString() });
  assert.equal(machineReadyForRender(stale), false);
  assert.equal(higherPriorityMachine(VPS, [stale], machineReadyForRender, env), undefined);
  assert.equal(machineReadyForRender(pc({})), false, 'no read time is not ready');
  assert.equal(machineReadyForRender(pc({ creditsReadAt: new Date().toISOString() })), true,
    'fresh ISO balance read: PC-first still applies');
  assert.equal(machineReadyForRender(pc({ creditsReadAt: Date.now() })), true, 'epoch ms still parses');
});

test('PC in maintenance cannot claim, so it does not block VPS', () => {
  const report = pc({ creditsReadAt: new Date().toISOString() }, { maintenance: true });
  assert.equal(higherPriorityMachine(VPS, [report], machineReadyForRender, env), undefined);
});

test('fresh VPS status names the machine and never tells the owner to switch the PC on', () => {
  const status = {
    worker: { running: true, configured: true, renderer: true, busy: false, lastError: 'connector_error' },
    machines: [{ machine: VPS, profiles: 1, renderer: true, busy: false, fresh: true, flowReady: false }],
    profiles: [{ id: 'vps-1', status: 'DISCONNECTED', credits: null }],
  };
  assert.deepEqual(freshMachinesOf(status).map(item => item.machine), [VPS]);
  const text = warnReasonText(status);
  assert.match(text, new RegExp(VPS));
  assert.match(text, /PC mati tidak masalah/);
  assert.doesNotMatch(text, /Nyalakan komputer|login Google/);
  assert.match(failName('connector_error'), /dicoba otomatis/);
});

test('product form carries no non-urgent description text', () => {
  const catalog = readFileSync(new URL('../src/components/catalog.tsx', import.meta.url), 'utf8');
  for (const gone of ['form-intro', 'Isi agar keranjang kuning tepat', 'Makin besar angka',
    'opsional, makin lengkap makin tepat', 'Porsi rotasi semua produk', 'ID produk TikTok Shop (boleh kosong)'])
    assert.ok(!catalog.includes(gone), gone);
  assert.match(catalog, /<summary>Detail produk<\/summary>/);
  assert.match(catalog, /<legend>Rotasi<\/legend>/);
});
