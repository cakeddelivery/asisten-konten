import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { drawRotationFor } from '../connector/account-pick.mjs';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('render flow_not_ready tanpa proyek = window fault, akun sehat tidak diistirahatkan', () => {
  assert.equal(drawRotationFor('flow_not_ready', { signedIn: true, inProject: false }).windowFault, true);
  const connector = read('connector/connector.mjs');
  const renderJob = connector.slice(connector.indexOf('async function renderJob'),
    connector.indexOf('// One 0-credit still'));
  // Window fault must be classified before any problem/rest is recorded,
  // exactly like the storyboard draw path PR #116 fixed.
  const classifyAt = renderJob.indexOf('drawRotationFor(');
  const recordAt = renderJob.indexOf('recordAccountProblem(');
  assert.ok(classifyAt >= 0, 'renderJob mengklasifikasi window fault');
  assert.ok(classifyAt < recordAt, 'klasifikasi sebelum recordAccountProblem');
  assert.match(renderJob, /windowFault/);
});

test('switchAccount akun sama menolak age-gate / needs-login seperti jalur switch', () => {
  const flow = read('connector/flow-accounts.mjs');
  const switchBody = flow.slice(flow.indexOf('export async function switchAccount'));
  const sameAccount = switchBody.slice(0, switchBody.indexOf('const home = first.tab.url'));
  assert.match(sameAccount, /AGE_RESTRICTED/);
  assert.match(sameAccount, /NEEDS_LOGIN/);
  assert.match(sameAccount, /account_age_restricted/);
});

test('openFirstProject memverifikasi expectedAccount sesudah proyek terbuka', () => {
  const flow = read('connector/flow-accounts.mjs');
  const openBody = flow.slice(flow.indexOf('export async function openFirstProject'),
    flow.indexOf('// Discovers the accounts'));
  // expectedAccount was accepted by callers but never read: a project that
  // bounced to the default account (segment stripped) passed as this
  // account's project. The panel identity must be checked before success.
  assert.match(openBody, /expectedAccount/);
  assert.ok((openBody.match(/expectedAccount/g) ?? []).length > 1,
    'expectedAccount benar-benar dipakai, bukan hanya parameter');
});

test('scan timeout antar-akun dilabeli timeout, bukan dibatalkan', () => {
  const flow = read('connector/flow-accounts.mjs');
  const discover = flow.slice(flow.indexOf('export async function discoverAccounts'));
  assert.match(discover, /scan_timeout/);
  assert.doesNotMatch(discover,
    /if \(shouldStop\?\.\(\)\) \{ onProgress\?\.\(\{ state: 'cancelled'/);
  const connector = read('connector/connector.mjs');
  assert.match(connector, /shouldStop: \(\) =>[^}]*'scan_timeout'/s);
});
