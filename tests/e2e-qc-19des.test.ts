import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { autoRetryableFailures } from '../src/lib/production-scheduler';

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');
const job = (error: string, createdAt: number, billing?: unknown) =>
  ({ draftId: 'd1', state: 'failed', error, creditsCharged: 0, billing, createdAt });

test('render auto-retry: attested-zero policy refusal bounded, before-spend does not eat budget', () => {
  const zero = { charged: 0, scenes: [{ charged: 0 }] };
  assert.deepEqual(autoRetryableFailures([job('flow_policy_refused', 3, zero), job('flow_policy_refused', 2, zero)]), ['d1']);
  assert.deepEqual(autoRetryableFailures([
    job('flow_policy_refused', 4, zero), job('flow_policy_refused', 3, zero), job('flow_policy_refused', 2, zero)]), [],
    'sesudah 3x eskalasi, tidak loop selamanya');
  assert.deepEqual(autoRetryableFailures([
    job('render_failed', 5), job('flow_ui_changed', 4), job('render_failed', 3)]), ['d1'],
    'before-spend tidak menghabiskan budget transient');
});

test('e2e wiring: priority kinds, per-draft jobs, deliver retryable, cover, retake batches, popup sweep', () => {
  const jobsRoute = read('src/app/api/connector/jobs/route.ts');
  assert.match(jobsRoute, /priorityWait\(a\.machine, 'storyboard'/);
  assert.match(jobsRoute, /priorityWait\(a\.machine, 'character'/);
  assert.match(jobsRoute, /browserPostCover\(post\.id, post\.leaseToken\)/, 'cover terkunci terambil walau produk tanpa foto');
  assert.match(read('src/lib/production-scheduler.ts'), /listConnectorJobsForDrafts\(data\.drafts\.map/);
  assert.match(read('src/lib/connector-jobs.ts'), /export function listConnectorJobsForDrafts/);
  assert.match(read('src/app/api/connector/deliver/route.ts'), /'assemble_failed' \}, 503\)/);
  assert.match(read('src/lib/connector-deliver.ts'), /DeliveryError\('subtitle_failed', 503\)/);
  const worker = read('connector/connector-worker.mjs');
  assert.match(worker, /start \+= 4/, 'retake semua shot gagal per batch 4');
  assert.doesNotMatch(worker, /failed\.length <= 4/);
  const connector = read('connector/connector.mjs');
  assert.match(connector, /sweepSafePopups\(profile\.cdpPort\)/);
  assert.match(connector, /maintenanceBusy \|\| cycle \|\| loadHeld\(\)/, 'ui-watch tunda saat scan/held');
  assert.match(connector, /Math\.max\(30_000/, 'refresh panel tidak tiap 15 detik');
  assert.match(read('connector/ui-watch.mjs'), /SAFE_POPUP_SWEEP/);
  assert.match(read('src/lib/production-scheduler.ts'), /regenerateHeldConnectorJob/, 'QC final terbukti gagal regenerate otomatis');
});
