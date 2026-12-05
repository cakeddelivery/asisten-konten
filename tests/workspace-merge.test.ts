import assert from 'node:assert/strict';
import test from 'node:test';
import { merge3 } from '../src/lib/workspace-merge';

const draft = (id: string, extra: Record<string, unknown> = {}) => ({ id, caption: 'c-' + id, scheduledAt: '2026-12-06T12:00:00.000Z', ...extra });

test('an edit in the dashboard survives Autopilot adding drafts and the scheduler moving one meanwhile', () => {
  const base = { profile: { name: 'Riwa' }, drafts: [draft('a'), draft('b', { scheduledAt: '2026-12-06T19:00:00.000Z' })] };
  const mine = { profile: { name: 'Riwa' }, drafts: [draft('a', { caption: 'caption baru' }), draft('b', { scheduledAt: '2026-12-06T19:00:00.000Z' })] };
  const theirs = { profile: { name: 'Riwa' }, drafts: [draft('a', { scheduledAt: '2026-12-07T12:00:00.000Z' }), draft('b', { scheduledAt: '2026-12-06T19:00:00.000Z' }), draft('c')] };
  assert.deepEqual(merge3(base, mine, theirs), { profile: { name: 'Riwa' }, drafts: [
    draft('a', { caption: 'caption baru', scheduledAt: '2026-12-07T12:00:00.000Z' }), draft('b', { scheduledAt: '2026-12-06T19:00:00.000Z' }), draft('c')] });
});

test('deletions on either side stay deleted; a record the other side changed is kept', () => {
  const base = { drafts: [draft('a'), draft('b'), draft('old')] };
  const mine = { drafts: [draft('b'), draft('old', { caption: 'masih dipakai' }), draft('new')] };
  const theirs = { drafts: [draft('a'), draft('b')] };
  assert.deepEqual(merge3(base, mine, theirs), { drafts: [draft('b'), draft('old', { caption: 'masih dipakai' }), draft('new')] },
    'mine deleted a; the server pruned old, but the owner just edited it; new is mine');
  assert.deepEqual(merge3({ drafts: [draft('a')] }, { drafts: [draft('a')] }, { drafts: [] }), { drafts: [] }, 'pruned by the server');
});

test('settings: one side wins where only it changed, the owner wins a real conflict, records match by accountId', () => {
  const base = { plan: 'FREE', production: { videosPerDay: 2, recommendedTimes: ['19:00'] }, productionProfiles: [{ accountId: 't1', enabled: true, shopAnchor: false }] };
  const mine = { plan: 'FREE', production: { videosPerDay: 3, recommendedTimes: ['12:00', '19:00'] }, productionProfiles: [{ accountId: 't1', enabled: true, shopAnchor: true }] };
  const theirs = { plan: 'PRO', production: { videosPerDay: 4, recommendedTimes: ['19:00'] }, productionProfiles: [{ accountId: 't1', enabled: false, shopAnchor: false }] };
  assert.deepEqual(merge3(base, mine, theirs), { plan: 'PRO', production: { videosPerDay: 3, recommendedTimes: ['12:00', '19:00'] },
    productionProfiles: [{ accountId: 't1', enabled: false, shopAnchor: true }] });
});

test('an optional field removed by the owner stays removed', () => {
  assert.deepEqual(merge3({ a: 1, note: 'x' }, { a: 1 }, { a: 2, note: 'x' }), { a: 2 });
});
