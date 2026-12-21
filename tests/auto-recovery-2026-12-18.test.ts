import assert from 'node:assert/strict';
import test from 'node:test';
import { capabilitySummary, chipLabelOf, profileFlowReady, queueLabel } from '../src/components/pc-status';
import { attestedZeroCharge, autoRetryableFailures, ownerWaitFailures, retryAt, spentNothing } from '../src/lib/production-scheduler';
import { safeFailCode } from '../src/lib/connector-resources';
import { failName } from '../src/lib/fail-code';

// 2026-12-18 16.16 WIB: Mukena render_failed waited for "Coba lagi" while
// CCTV said Google Flow siap merender and the chip said Flow belum siap.
// Production must recover by itself from the existing products.

const job = (draftId: string, error: string, n = 1, extra: Record<string, unknown> = {}) =>
  ({ draftId, state: 'failed', error, createdAt: n * 1000, finishedAt: n * 1000 + 500, ...extra });

test('a generic render_failed with no charge recorded is retried by itself, bounded', () => {
  assert.deepEqual(autoRetryableFailures([job('mukena', 'render_failed')]), ['mukena']);
  assert.deepEqual(ownerWaitFailures([job('mukena', 'render_failed')]), []);
  // Budget exhausted: escalate to the owner instead of looping forever.
  const three = [job('mukena', 'render_failed', 1), job('mukena', 'flow_render_failed', 2), job('mukena', 'render_failed', 3)];
  assert.deepEqual(autoRetryableFailures(three), []);
  assert.deepEqual(ownerWaitFailures(three), ['mukena']);
});

test('a failure attested charged 0 never waits for the owner, whatever its code', () => {
  const zero = job('a', 'render_failed', 1, { billing: { charged: 0, scenes: [{ charged: 0 }, { charged: 0 }] } });
  assert.equal(attestedZeroCharge(zero), true);
  assert.deepEqual(autoRetryableFailures([zero, job('a', 'render_failed', 0)]), ['a'],
    'even past the attempt budget, proven-zero is safe to retry');
  const unknownScene = job('b', 'flow_result_mismatch', 1, { billing: { charged: 0, scenes: [{ charged: null }] } });
  assert.equal(attestedZeroCharge(unknownScene), false, 'an unknown scene charge attests nothing');
});

test('a render Flow actually charged for still waits for the owner', () => {
  assert.deepEqual(autoRetryableFailures([job('a', 'render_failed', 1, { creditsCharged: 24 })]), []);
  assert.deepEqual(ownerWaitFailures([job('a', 'render_failed', 1, { billing: { charged: 24 } })]), ['a'],
    'the charge in the billing JSON counts, not only the column');
  assert.deepEqual(autoRetryableFailures([job('a', 'flow_policy_refused')]), [],
    'a policy refusal is not retried blindly');
});

test('failures before anything was generated are before-spend', () => {
  for (const code of ['chrome_not_started', 'chrome_not_found', 'resource_held', 'disk_free_low', 'prompt_missing', 'brief_invalid'])
    assert.equal(spentNothing(code), true, code);
});

test('specific Flow failure codes survive storage and read in plain words', () => {
  for (const code of ['flow_render_failed', 'flow_queue_failed', 'flow_result_mismatch', 'flow_file_missing', 'flow_file_empty', 'prompt_missing'])
    assert.equal(safeFailCode(code), code, code);
  assert.match(failName('flow_render_failed'), /dicoba lagi otomatis/);
  assert.match(failName('render_failed'), /dicoba lagi otomatis/);
});

test('auto-retried failures wait a minute, doubling, capped at five', () => {
  assert.equal(retryAt([job('d', 'render_failed', 1)], 'd'), 1500 + 60_000);
  assert.equal(retryAt([job('d', 'render_failed', 1), job('d', 'render_failed', 2)], 'd'), 2500 + 120_000);
});

const now = Date.parse('2026-12-18T09:16:00.000Z');
const worker = { running: true, configured: true, renderer: true, busy: false, lastError: null };
const openProfile = { id: 'vps-1', status: 'OPEN', fresh: true, account: 'a@example.com', credits: 50,
  accounts: [{ account: 'a@example.com', credits: 50, creditsReadAt: new Date(now - 60_000).toISOString(), scanState: 'ready' }] };

test('a reopened OPEN window with a fresh balance is ready, like the server judges it', () => {
  assert.equal(profileFlowReady(openProfile as never, now), true);
  assert.equal(profileFlowReady({ ...openProfile, status: 'NEEDS_LOGIN' } as never, now), false);
});

test('the chip names the real blocker, not Flow, when Flow is ready', () => {
  const failedAuto = { worker, profiles: [openProfile],
    queue: [{ draftId: 'mukena', scheduledAt: new Date(now + 3600_000).toISOString(), state: 'failed', reason: 'render_failed', retry: false }] };
  assert.equal(chipLabelOf(failedAuto as never), 'Render gagal, dicoba lagi otomatis');
  const failedOwner = { worker, profiles: [openProfile],
    queue: [{ draftId: 'mukena', scheduledAt: new Date(now + 3600_000).toISOString(), state: 'failed', reason: 'render_failed', retry: true }] };
  assert.equal(chipLabelOf(failedOwner as never), 'Render gagal — perlu tindakan');
  const flowDown = { worker, profiles: [{ ...openProfile, status: 'NEEDS_LOGIN' }], queue: [] };
  assert.equal(chipLabelOf(flowDown as never), 'Flow belum siap');
});

test('credit count dedupes accounts across machines and only counts fresh balances', () => {
  const stale = { account: 'b@example.com', credits: 80, creditsReadAt: new Date(now - 3600_000).toISOString(), scanState: 'ready' };
  const status = { worker, machines: [{ machine: 'VM-18-187-ubuntu', profiles: 1, renderer: true, busy: false, fresh: true }],
    profiles: [
      { ...openProfile, accounts: [...openProfile.accounts, stale] },
      { id: 'pc-1', status: 'READY', fresh: true, account: 'a@example.com', credits: 50,
        accounts: [{ account: 'a@example.com', credits: 50, creditsReadAt: new Date(now - 120_000).toISOString(), scanState: 'ready' }] },
    ], queue: [] };
  const credit = capabilitySummary(status as never, now).find(c => c.key === 'credit');
  assert.equal(credit?.text, '1 dari 2 akun di mesin segar siap render · 1 saldo belum terbaca segar');
});

test('a failed video being retried automatically says so, without a Coba lagi demand', () => {
  const label = queueLabel({ draftId: 'mukena', scheduledAt: new Date(now).toISOString(),
    state: 'failed', reason: 'render_failed', retry: false } as never, 'warn');
  assert.match(label?.text ?? '', /dicoba lagi otomatis tanpa menunggu pemilik/);
});
