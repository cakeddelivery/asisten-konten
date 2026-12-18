import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crewOf, divisions, handoffs, type OfficeStatus } from '../src/lib/virtual-office';
import type { Blocker } from '../src/lib/production-health';

const now = Date.parse('2026-12-05T03:00:00Z');
const blocker = (key: string, level: Blocker['level']): Blocker => ({ key, level, title: 'T ' + key, body: 'B ' + key, href: '/x', action: 'Fix', push: true, scope: 'shared' });
const item = (draftId: string, state: string, minutes = 60, title = 'Video ' + draftId) =>
  ({ draftId, state, reason: null, title, scheduledAt: new Date(now + minutes * 60_000).toISOString() });
const of = (status: OfficeStatus | undefined, id: string) => crewOf(status, now).find(crew => crew.id === id)!;

test('six divisions in production order, everyone idle while loading', () => {
  assert.deepEqual(divisions.map(d => d.id), ['raka', 'sari', 'bima', 'dewi', 'joko', 'laras']);
  assert.equal(new Set(divisions.map(d => d.division)).size, 6);
  const crew = crewOf(undefined, now);
  assert.equal(crew.length, 6);
  assert.ok(crew.every(c => c.state === 'idle' && c.blockers.length === 0));
});

test('queue states put the right division to work', () => {
  const status: OfficeStatus = { queue: [item('a', 'queued'), item('b', 'rendering'), item('c', 'ready'), item('d', 'posting')] };
  for (const id of ['bima', 'dewi', 'laras']) assert.equal(of(status, id).state, 'working', id);
  assert.equal(of(status, 'joko').state, 'idle', 'ready video is not QC work');
  assert.match(of(status, 'dewi').bubble, /Video b/);
  assert.equal(of(status, 'raka').state, 'idle');
});

test('urgent blockers turn the owning division red, warnings only when not working', () => {
  const status: OfficeStatus = {
    queue: [item('a', 'rendering')],
    health: [blocker('flow-no-credit', 'urgent'), blocker('render-late', 'warn'), blocker('held', 'warn'), blocker('shop-expiry:toko', 'urgent'), blocker('autopilot:quota', 'warn')],
  };
  const dewi = of(status, 'dewi');
  assert.equal(dewi.state, 'error');
  assert.equal(dewi.blockers.length, 2);
  assert.equal(of(status, 'joko').state, 'attention');
  assert.equal(of(status, 'laras').state, 'error');
  assert.equal(of(status, 'raka').state, 'attention');
  assert.equal(of(status, 'sari').state, 'idle');
});

test('every blocker key the health check makes has an owner', () => {
  const keys = ['scheduler-unreadable', 'scheduler-stopped', 'pc-offline', 'flow-no-account', 'flow-no-credit', 'worker-error', 'render-failed',
    'post-stopped', 'held', 'posting-stuck', 'ready-late', 'render-late', 'not-queued:no_account', 'autopilot:x', 'drafts-full', 'shop-expiry:a', 'cart-gap', 'cart-held', 'cart-none', 'backup-stale'];
  for (const key of keys) assert.equal(divisions.filter(d => d.blockers(key)).length, 1, key);
});

test('offline PC sends Dewi away, Laras shows the next post time', () => {
  const status: OfficeStatus = { code: 'flow_host_unavailable', queue: [item('a', 'not_queued', 90, 'Gamis hitam')] };
  assert.equal(of(status, 'dewi').state, 'away');
  const laras = of(status, 'laras');
  assert.equal(laras.state, 'idle');
  assert.equal(laras.bubble, 'Belum ada jadwal', 'not_queued video is never claimed scheduled');
});

test('recent Autopilot writing puts Raka and Sari to work', () => {
  const status: OfficeStatus = { autopilot: { lastRun: now, lastCreatedAt: now - 60_000 } };
  assert.equal(of(status, 'raka').state, 'working');
  assert.equal(of(status, 'sari').state, 'working');
});

test('handoffs follow the line and are deduplicated', () => {
  const before: OfficeStatus = { queue: [item('a', 'queued'), item('b', 'queued'), item('c', 'rendering'), item('d', 'ready')] };
  const after: OfficeStatus = { queue: [item('a', 'rendering'), item('b', 'rendering'), item('c', 'ready'), item('d', 'posting'), item('e', 'not_queued')] };
  assert.deepEqual(handoffs(before, after), [['bima', 'dewi'], ['dewi', 'joko'], ['joko', 'laras'], ['sari', 'bima']]);
  assert.deepEqual(handoffs(undefined, after), []);
  assert.deepEqual(handoffs(after, after), []);
});
