import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { updateLaneDecision, updateStatusText } from '../connector/update-lane.mjs';
import { SELECTORS } from '../connector/tiktok-poster.mjs';
import { machineUpdateText } from '../src/components/pc-status';
import { sanitizeConnectorReport } from '../src/lib/connector-jobs';
import {
  SCHEDULE_HANDOVER_ATTEMPTS, claimBrowserPost as claimRaw, enqueueDirectJob,
  finishBrowserPost as finishRaw, listDirectJobs, scheduleRetryDelayMs,
} from '../src/lib/tiktok-direct-queue';
import { browserAccountId } from '../src/lib/browser-tiktok';
import { seedWorkspaceRow } from './seed-workspace';

test('update lane: held, scanning and maintenance never block the fix', () => {
  const base = { autoUpdate: true, hasServer: true, now: 1_000_000, nextAt: 0 };
  assert.equal(updateLaneDecision({ ...base, held: true }).action, 'run');
  assert.equal(updateLaneDecision({ ...base, scanning: true }).action, 'run');
  assert.equal(updateLaneDecision({ ...base, maintenanceBusy: true }).action, 'run');
  assert.equal(updateLaneDecision({ ...base, held: true, scanning: true, maintenanceBusy: true }).action, 'run');
  // Only real work in flight waits, and only for the restart.
  assert.equal(updateLaneDecision({ ...base, busy: true }).action, 'wait_idle');
  assert.equal(updateLaneDecision({ ...base, restartPending: true, busy: true }).action, 'wait_idle');
  assert.equal(updateLaneDecision({ ...base, restartPending: true, held: true }).action, 'restart');
  assert.equal(updateLaneDecision({ ...base, nextAt: base.now + 60_000 }).action, 'wait_due');
  assert.equal(updateLaneDecision({ ...base, autoUpdate: false }).action, 'off');
  assert.match(updateStatusText({ state: 'downloading', toRelease: 2026121806 }), /mengunduh pembaruan connector ke rilis 2026121806/);
  assert.match(machineUpdateText({ state: 'failed', note: 'server tidak menjawab' }), /dicoba lagi otomatis/);
});

test('update status survives report sanitizing, foreign fields do not', () => {
  const clean = sanitizeConnectorReport({
    machine: 'VM-18-187-ubuntu', profiles: [], tiktok: [],
    update: { state: 'downloading', at: '2026-12-18T05:00:00.000Z', fromRelease: 2026121803, toRelease: 2026121806, note: 'ok', token: 'secret' },
  }) as { update?: Record<string, unknown> };
  assert.deepEqual(clean.update, { state: 'downloading', at: '2026-12-18T05:00:00.000Z', fromRelease: 2026121803, toRelease: 2026121806, note: 'ok' });
  const bad = sanitizeConnectorReport({ machine: 'VM-1', profiles: [], tiktok: [], update: { state: 'pwned' } }) as { update?: unknown };
  assert.equal(bad.update, undefined);
});

test('schedule selectors cover described labels and picker variants', () => {
  const xpaths = (list: readonly { xpath?: string }[]) => list.map(spec => spec.xpath ?? '').join('\n');
  assert.match(xpaths(SELECTORS.scheduleOption), /starts-with\(normalize-space\(\.\),'Schedule'\)/);
  assert.match(xpaths(SELECTORS.scheduleOption), /data-e2e,'schedule'/);
  assert.match(xpaths(SELECTORS.datePicker), /DatePicker/);
  assert.match(xpaths(SELECTORS.timePicker), /TimePicker/);
  assert.ok(SELECTORS.scheduled.some(spec => spec.text === 'berhasil dijadwalkan'));
});

const VIDEO = Buffer.from('00000020ftypisom' + 'x'.repeat(64));
function env(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'asko-schedule-update-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  Object.assign(process.env, {
    ASKO_DB_PATH: join(dir, 'test.sqlite'), ASKO_STORAGE_KEY: '0'.repeat(64),
  });
  seedWorkspaceRow(['11111111-1111-4111-8111-111111111111']);
}
const leases = new Map<string, string>();
function claim(accounts: string[], now: number) {
  const claimed = claimRaw(accounts, now);
  if (claimed) leases.set(claimed.id, claimed.leaseToken);
  return claimed;
}
const finish = (id: string, result: Parameters<typeof finishRaw>[1], now: number) =>
  finishRaw(id, result, now, leases.get(id) ?? null);

test('hand-over budget is its own: label failures and selector hiccups do not disable native scheduling early', t => {
  env(t);
  const account = browserAccountId('diana.livina');
  const now = Date.parse('2026-12-18T05:00:00Z');
  const id = 'a1111111-1111-4111-8111-111111111111';
  enqueueDirectJob(id, account, 'Gamis', now + 2 * 86_400_000, 10, VIDEO, undefined, account);
  let at = now;
  // Three failures before the Schedule step used to exhaust the shared
  // 3-attempt budget and fall back to posting at its time.
  for (let i = 0; i < 3; i++) {
    const next = claim([account], at);
    assert.equal(next?.id, id);
    assert.ok(next?.scheduleAt, 'still handed to TikTok scheduler');
    finish(id, { ok: false, code: 'ai_label_not_set', retry: true, step: 'ai_label' }, at);
    at += scheduleRetryDelayMs(i + 1) + 60_000;
  }
  // Selector hiccups also retry beyond the old budget, with backoff.
  for (let i = 0; i < 3; i++) {
    const next = claim([account], at);
    assert.equal(next?.id, id);
    assert.ok(next?.scheduleAt);
    finish(id, { ok: false, code: 'schedule_unavailable', step: 'schedule_option' }, at);
    at += 61 * 60_000;
  }
  const again = claim([account], at);
  assert.equal(again?.id, id, 'still retrying native schedule within its own budget');
  assert.ok(again?.scheduleAt);
  finish(id, { ok: true, scheduled: true, aiLabel: true, contentCheck: true }, at);
  const row = (listDirectJobs() as { id: string; state: string }[]).find(job => job.id === id);
  assert.equal(row?.state, 'TIKTOK_SCHEDULED');
  assert.ok(SCHEDULE_HANDOVER_ATTEMPTS >= 8);
});
