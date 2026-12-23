import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { draftStatusLabel } from '../src/components/workspace';

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');

test('skipped tampil Dilewati, bukan lewat jadwal belum beres', () => {
  const now = Date.parse('2026-12-21T03:11:00Z');
  const past = { scheduledAt: new Date(now - 19 * 3600_000).toISOString() };
  const label = draftStatusLabel(past, { draftId: 'x', scheduledAt: past.scheduledAt, state: 'skipped', reason: 'skipped_overdue', retry: true }, now);
  assert.equal(label.status, 'Dilewati (terlewat) — tidak di-retry sistem');
  assert.equal(label.short, 'Dilewati');
  assert.equal(label.overdue, false);
});

test('draft storyboard tanpa job terminal skipped dan panel fokus slot baru', () => {
  const scheduler = read('src/lib/production-scheduler.ts');
  assert.match(scheduler, /Draft-level terminal skip/);
  assert.match(scheduler, /state: 'skipped', reason: 'skipped_overdue'/);
  assert.match(scheduler, /terminal skipped overdue never heads the panel/);
  assert.match(scheduler, /skipOverdueStoryboardScenes/);
  assert.match(scheduler, /one broken draft must not starve/);
  const workspace = read('src/components/workspace.tsx');
  assert.match(workspace, /dilewati \(terlewat, tidak di-retry sistem\)/);
  assert.ok(workspace.indexOf('...upcoming,') < workspace.indexOf('...scheduled.filter'),
    'agenda slot baru sebelum yang terlewat');
  const pc = read('src/components/pc-status.tsx');
  assert.match(pc, /Dilewati \(terlewat\)/);
  assert.match(pc, /!\[.ready.,.posted.,.skipped.\]/);
});

test('storyboard overdue terminal, sweep anti-starvation, retry manual revive', () => {
  const store = read('src/lib/storyboard-store.ts');
  assert.match(store, /skipOverdueStoryboardScenes/);
  assert.match(store, /state='skipped', error='skipped_overdue'/);
  assert.match(store, /reviveSkippedStoryboardScenes/);
  assert.match(store, /sweepBlockingStoryboards\(limit = 32/);
  assert.match(store, /state='failed' AND updated_at<=\?/);
  const route = read('src/app/api/production/schedule/route.ts');
  assert.match(route, /reviveSkippedStoryboardScenes\(draftId, Date\.now\(\)\)/);
});

test('Flow: satu jendela hidup lagi walau held, storyboard rest pendek, Desktop bounded', () => {
  const connector = read('connector/connector.mjs');
  assert.match(connector, /held: loadHeld\(\) && answering\.size > 0/);
  assert.match(connector, /forceOne: answering\.size === 0/);
  assert.match(connector, /!profiles\.some\(windowReady\)/);
  assert.match(connector, /if \(cycle\) return \"scanning\"/);
  // Rest per mapped code lives in account-pick (audit 2026-12-21):
  // flow_not_ready rests 3 minutes, usage limit 30, rotation bounded.
  const pick = read('connector/account-pick.mjs');
  assert.match(pick, /flow_not_ready: 3 \* 60_000/);
  assert.match(pick, /flow_usage_limit: 30 \* 60_000/);
  assert.match(connector, /drawStillWithRotation/);
  const route = read('src/app/api/connector/jobs/route.ts');
  assert.match(route, /outdated-storyboard:/);
  assert.equal(read('connector/VERSION').trim(), '2026122104');
  assert.match(read('src/lib/connector-brief.ts'), /mukena-selasa-21des-v39/);
});
