import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { drawRotationFor } from '../connector/account-pick.mjs';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('flow_not_ready tanpa proyek = window fault: tidak rotasi, tidak istirahatkan akun sehat', () => {
  assert.deepEqual(drawRotationFor('flow_not_ready', { signedIn: true, inProject: false }),
    { rotate: false, restMs: 0, windowFault: true });
  // Account-shaped flow_not_ready still rotates with a short rest.
  assert.equal(drawRotationFor('flow_not_ready', { signedIn: false, inProject: false }).rotate, true);
  assert.equal(drawRotationFor('flow_not_ready').rotate, true);
  assert.equal(drawRotationFor('flow_usage_limit').rotate, true);
});

test('switchAccount akun sama di home Flow membuka proyek dulu (bukan pulang awal)', () => {
  const flow = read('connector/flow-accounts.mjs');
  const switchBody = flow.slice(flow.indexOf('export async function switchAccount'));
  const sameAccount = switchBody.slice(0, switchBody.indexOf('const home = first.tab.url'));
  assert.match(sameAccount, /openFirstProject/);
  assert.match(sameAccount, /project_open_failed/);
  assert.match(sameAccount, /readActiveAccount/);
});

test('draw storyboard meneruskan error ke rotasi dan scan timeout tidak dilabeli dibatalkan', () => {
  const connector = read('connector/connector.mjs');
  assert.match(connector, /drawRotationFor\(lastCode, error\)/);
  assert.doesNotMatch(connector, /setTimeout\(\(\) => \{ if \(generation === scanGeneration\) scanGeneration\+\+; \}, SCAN_WINDOW_TIMEOUT_MS\)/);
});

test('connector candidate 2026122402 / flow-ready-24des-v41, revival QC lama tetap', () => {
  assert.equal(read('connector/VERSION').trim(), '2026122402');
  assert.match(read('connector/brief-version.mjs'), /flow-ready-24des-v41/);
  assert.match(read('src/lib/connector-brief.ts'), /2026122402/);
  assert.match(read('src/lib/storyboard-scenes.ts'), /STORYBOARD_QC_REVIVAL_ID = 'qc-hook-24des-v40'/);
});
