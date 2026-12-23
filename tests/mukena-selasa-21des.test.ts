import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { chooseAccount } from '../connector/account-pick.mjs';
import { flowCreditSummary } from '../src/lib/flow-credit-summary';
import { machineReadyForRender, machineReadyForStoryboard, RENDER_CREDITS_NEEDED } from '../src/lib/connector-machine-priority';
import { CONNECTOR_BRIEF_RELEASE, CONNECTOR_BRIEF_VERSION } from '../src/lib/connector-brief';

// Mukena Selasa 2026-12-21 malam: PR #113 live (web 46398a7, VPS
// 2026122104), storyboard no_profile percobaan 2/3, Flow saldo 5 kredit
// tidak stabil 0 siap, Desktop basi.

test('versi connector/brief sinkron naik dari PR #113', () => {
  assert.equal(CONNECTOR_BRIEF_RELEASE, 2026122104);
  assert.equal(CONNECTOR_BRIEF_VERSION, 'mukena-selasa-21des-v39');
  assert.equal(readFileSync('connector/VERSION', 'utf8').trim(), '2026122104');
  assert.match(readFileSync('connector/brief-version.mjs', 'utf8'), /mukena-selasa-21des-v39/);
});

test('no_profile: 3 akun unusable di kepala pool tidak memblokir akun usable berikutnya', async () => {
  const mk = (id: string, account: string, credits: number) =>
    ({ profile: { id }, account, authUser: 0, credits });
  const candidates = [
    mk('vps-1', 'x1@example.com', 50), mk('vps-1', 'x2@example.com', 50),
    mk('vps-1', 'x3@example.com', 50), mk('vps-1', 'x4@example.com', 50),
    mk('vps-2', 'good@example.com', 50),
  ];
  const used: string[] = [];
  const chosen = await chooseAccount(candidates, 0, {
    use: async (c: { account: string }) => { used.push(c.account); return c.account === 'good@example.com'; },
    readLive: async (c: { account: string }) => ({ account: c.account, credits: 50 }),
    remember: () => {},
  });
  assert.equal(chosen?.account, 'good@example.com',
    'storyboard 0 kredit mencapai akun usable, bukan no_profile');
  assert.ok(!used.includes('x4@example.com'),
    'jendela rusak tetap dibatasi 3 percobaan, akun ke-4 jendela sama tidak disentuh');
});

test('saldo segar 50 tidak hilang karena scanState transient credits_unreadable', () => {
  const now = Date.now();
  const fresh = new Date(now - 60_000).toISOString();
  const summary = flowCreditSummary([{
    fresh: true, status: 'READY', account: 'a@example.com', credits: 50,
    creditsReadAt: fresh, scanState: 'credits_unreadable',
    accounts: [{ account: 'a@example.com', credits: 50, creditsReadAt: fresh, scanState: 'credits_unreadable' }],
  }], now);
  assert.equal(summary.readyCredit, 1);
  assert.equal(summary.freshCreditsTotal, 50);
});

test('saldo segar 5: bukan siap render brief terkunci 20, storyboard 0 kredit tetap siap', () => {
  const now = Date.now();
  const report = {
    machine: 'VM-18-187-ubuntu', fresh: true, release: 2026122104,
    worker: { running: true, configured: true, renderer: true },
    profiles: [{ status: 'READY', account: 'a@example.com', accounts: [
      { account: 'a@example.com', credits: 5, creditsReadAt: new Date(now - 60_000).toISOString() }] }],
  };
  assert.equal(RENDER_CREDITS_NEEDED, 20);
  assert.equal(machineReadyForRender(report as never), false,
    '5 kredit tidak memblokir fallback/Desktop yang bisa bayar 20');
  assert.equal(machineReadyForStoryboard(report as never), true,
    'storyboard 0 kredit jalan walau saldo 5');
  const rich = structuredClone(report);
  rich.profiles[0].accounts[0].credits = 50;
  // 10 menit lalu: masih segar (jendela 20 menit, sama dengan summary).
  rich.profiles[0].accounts[0].creditsReadAt = new Date(now - 10 * 60_000).toISOString();
  assert.equal(machineReadyForRender(rich as never), true);
});

test('connector: saldo segar tidak ditimpa null dan tidak di-stamp ulang', () => {
  const src = readFileSync('connector/connector.mjs', 'utf8');
  assert.match(src, /keptFreshBalance/);
  assert.match(src, /!keptFreshBalance\) known\.creditsReadAt/);
});
