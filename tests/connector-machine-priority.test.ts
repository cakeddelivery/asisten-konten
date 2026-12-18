import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { POST } from '../src/app/api/connector/jobs/route';
import { createConnectorJob, recordConnectorStatus } from '../src/lib/connector-jobs';
import {
  connectorMachinePriority, higherPriorityMachine, machineReadyForPost,
  machineReadyForRender, type ConnectorMachineReport,
} from '../src/lib/connector-machine-priority';

const PC = 'DESKTOP-TU2JAL8';
const VPS = 'VM-18-187-ubuntu';
const env = { ASIKO_CONNECTOR_MACHINE_PRIORITY: `${PC},${VPS}` };
const readyPc = (patch: Partial<ConnectorMachineReport> = {}): ConnectorMachineReport => ({
  machine: PC, fresh: true,
  worker: { running: true, configured: true, renderer: true, busy: false },
  profiles: [{ id: 'pc-1', status: 'OPEN', account: 'flow.pc@gmail.com', credits: 100, creditsReadAt: new Date().toISOString(),
    tiktok: { username: 'diana.livina', loggedIn: true } }],
  tiktok: [{ username: 'diana.livina' }],
  ...patch,
});

test('priority is opt-in config, sanitised and de-duplicated', () => {
  assert.deepEqual(connectorMachinePriority({}), []);
  assert.deepEqual(connectorMachinePriority({ ASIKO_CONNECTOR_MACHINE_PRIORITY: ' , ' }), []);
  assert.deepEqual(connectorMachinePriority(env), [PC, VPS]);
  assert.deepEqual(connectorMachinePriority(
    { ASIKO_CONNECTOR_MACHINE_PRIORITY: `${PC},${PC.toLowerCase()},${VPS}` }), [PC, VPS]);
});

test('fresh ready PC blocks VPS render and post claims; PC itself is never blocked', () => {
  assert.equal(machineReadyForRender(readyPc()), true);
  assert.equal(machineReadyForPost(readyPc(), ['diana.livina']), true);
  assert.equal(higherPriorityMachine(VPS, [readyPc()], machineReadyForRender, env), PC);
  assert.equal(higherPriorityMachine(VPS, [readyPc()],
    report => machineReadyForPost(report, ['diana.livina']), env), PC);
  assert.equal(higherPriorityMachine(PC, [readyPc()], machineReadyForRender, env), undefined);
  assert.equal(higherPriorityMachine(VPS, [readyPc()], machineReadyForRender, {}), undefined,
    'unset env keeps legacy first-come behaviour');
});

test('stale, busy, controlling, resource-held, logged-out or wrong-account PC does not block fallback', () => {
  const variants: ConnectorMachineReport[] = [
    readyPc({ fresh: false }),
    readyPc({ worker: { running: true, configured: true, renderer: true, busy: true } }),
    readyPc({ worker: { running: true, configured: true, renderer: true, controlling: true } }),
    readyPc({ resources: { held: true } as ConnectorMachineReport['resources'] }),
    readyPc({ resources: { held: false, stale: true } as ConnectorMachineReport['resources'] }),
    readyPc({ profiles: [{ id: 'pc-1', status: 'NEEDS_LOGIN' }] }),
    readyPc({ profiles: [{ id: 'pc-1', status: 'OPEN', account: 'flow.pc@gmail.com', credits: 0 }] }),
  ];
  for (const report of variants) {
    assert.equal(higherPriorityMachine(VPS, [report], machineReadyForRender, env), undefined);
  }
  assert.equal(machineReadyForPost(readyPc(), ['akun.lain']), false,
    'TikTok username affinity: another account on PC never blocks VPS posting');
});

function routeHarness(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'asko-priority-'));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; rmSync(dir, { recursive: true, force: true }); });
  Object.assign(process.env, {
    ASKO_DB_PATH: join(dir, 'test.sqlite'),
    ASKO_PRIVATE_ORIGIN: 'https://asko.example',
    ASKO_PRIVATE_PASSWORD: 'test-password-that-is-long-enough-1234',
    ASKO_STORAGE_KEY: 'ab'.repeat(32),
    ASIKO_CONNECTOR_MACHINE_PRIORITY: `${PC},${VPS}`,
  });
  delete process.env.ASIKO_ACCOUNT_SLOTS;
  const auth = { authorization: 'Basic ' +
    Buffer.from('owner:test-password-that-is-long-enough-1234').toString('base64') };
  const post = async (body: unknown) => {
    const response = await POST(new Request('http://localhost/api/connector/jobs', {
      method: 'POST', headers: { 'content-type': 'application/json', ...auth },
      body: JSON.stringify(body),
    }));
    return response.json() as Promise<Record<string, unknown>>;
  };
  const reportPc = (now = Date.now(), busy = false) => recordConnectorStatus({
    machine: PC,
    worker: { running: true, configured: true, renderer: true, busy },
    profiles: [{ id: 'pc-1', status: 'OPEN', account: 'flow.pc@gmail.com', credits: 100, creditsReadAt: new Date().toISOString(),
      tiktok: { username: 'diana.livina', loggedIn: true } }],
    tiktok: [{ profileId: 'pc-1', username: 'diana.livina' }],
  }, now);
  return { post, reportPc };
}

test('route: VPS render/post claims wait for fresh ready PC, then fallback when PC is busy or stale', async t => {
  const { post, reportPc } = routeHarness(t);
  createConnectorJob('11111111-1111-4111-8111-111111111111', 8, '720p', ['sesi-a']);
  reportPc();

  assert.deepEqual(await post({ action: 'claim', machine: VPS,
    capabilities: { accountSlots: 1 } }),
    { code: 'no_job', waiting: 'higher_priority_machine_available' });
  assert.deepEqual(await post({ action: 'claim_post', machine: VPS,
    usernames: ['diana.livina'], capabilities: { accountSlots: 1 } }),
    { code: 'no_job', waiting: 'higher_priority_machine_available' });

  // PC claim is not blocked by its own priority (brief is invalid in this
  // fixture, which proves it reached the normal legacy claim path).
  const pcClaim = await post({ action: 'claim', machine: PC,
    capabilities: { accountSlots: 1 } });
  assert.equal(pcClaim.waiting, 'brief_invalid');

  reportPc(Date.now(), true);
  const busyFallback = await post({ action: 'claim', machine: VPS,
    capabilities: { accountSlots: 1 } });
  assert.equal(busyFallback.waiting, 'brief_invalid', 'busy PC lets VPS fall back');

  reportPc(Date.now() - 91_000);
  const staleFallback = await post({ action: 'claim_post', machine: VPS,
    usernames: ['diana.livina'], capabilities: { accountSlots: 1 } });
  assert.deepEqual(staleFallback, { code: 'no_job' }, 'stale PC lets VPS post');
});
