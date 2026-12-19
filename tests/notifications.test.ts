import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { noticesFor, HELD_REMINDER_MS } from '../src/lib/notifier';
import { forgetNotified, lastNotified, markNotified, pushPublicKey, pushSubscriptionCount, savePushSubscription } from '../src/lib/push-notifications';
import type { QueueItem } from '../src/lib/production-scheduler';

function db(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'asko-push-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  delete process.env.ASKO_VAPID_PUBLIC_KEY; delete process.env.ASKO_VAPID_PRIVATE_KEY;
  Object.assign(process.env, { ASKO_DB_PATH: join(dir, 'test.sqlite'), ASKO_STORAGE_KEY: '0'.repeat(64), ASKO_PRIVATE_ORIGIN: 'https://asko.example' });
}

const NOW = Date.parse('2026-12-05T10:00:00Z');
const item = (over: Partial<QueueItem>): QueueItem => ({ draftId: 'd1', scheduledAt: new Date(NOW - 3600_000).toISOString(), state: 'queued', reason: null, ...over });

test('the server makes its own push keys once and keeps them', t => {
  db(t);
  const key = pushPublicKey();
  assert.match(String(key), /^[A-Za-z0-9_-]{80,}$/, 'a VAPID public key');
  assert.equal(pushPublicKey(), key, 'the same key after it was made');
  process.env.ASKO_VAPID_PUBLIC_KEY = 'from-env'; process.env.ASKO_VAPID_PRIVATE_KEY = 'secret';
  assert.equal(pushPublicKey(), 'from-env', 'keys set in the environment win');
  savePushSubscription({ endpoint: 'https://push.example/1', keys: { p256dh: 'p', auth: 'a' } });
  savePushSubscription({ endpoint: 'https://push.example/1', keys: { p256dh: 'p', auth: 'a' } });
  assert.equal(pushSubscriptionCount(), 1, 'one device, subscribed twice, is one device');
});

test('held videos, stopped posts, spent failures and a PC that is off before a video are told', () => {
  const notices = noticesFor([
    item({ draftId: 'held', state: 'post_failed', reason: 'qc_failed', detail: 'Shot 3: jaket jadi biru', title: 'Manuk Koak' }),
    item({ draftId: 'post', state: 'post_failed', reason: 'captcha', autoRetry: { kind: 'verify', attempt: 6, budget: 6, owner: true } }),
    item({ draftId: 'render', state: 'failed', reason: 'flow_render_failed', retry: true }),
    item({ draftId: 'free', state: 'failed', reason: 'insufficient_credits', retry: false }),
    item({ draftId: 'soon', state: 'queued', scheduledAt: new Date(NOW + 3600_000).toISOString() }),
  ], { reportedAt: NOW - 30 * 60_000 }, NOW);
  assert.deepEqual(notices.map(n => n.key), ['held:held', 'post:post:captcha', 'render:render', 'pc-offline']);
  assert.match(notices[0].body, /^Manuk Koak: Shot 3: jaket jadi biru\. .*Setujui & posting/);
  assert.equal(notices[0].every, HELD_REMINDER_MS, 'a held video is reminded until approved');
  assert.equal(notices[1].every, undefined, 'a stopped post is told once');
  assert.ok(notices.every(n => n.url === '/dashboard?pc=1'));
  assert.ok(!noticesFor([item({ state: 'queued', scheduledAt: new Date(NOW + 3600_000).toISOString() })], { reportedAt: NOW - 60_000 }, NOW).length,
    'a connector that reported a minute ago is on');
  assert.ok(!noticesFor([item({ state: 'queued', scheduledAt: new Date(NOW + 5 * 3600_000).toISOString() })], { reportedAt: NOW - 3600_000 }, NOW).length,
    'nothing due soon: no alarm about the PC');
});

test('a notice is remembered until its cause is gone', t => {
  db(t);
  markNotified('held:a', NOW);
  markNotified('held:a', NOW + 1);
  assert.deepEqual({ ...lastNotified('held:a') }, { sent_at: NOW + 1, count: 2 });
  forgetNotified(['held:a']);
  assert.ok(lastNotified('held:a'), 'still held: kept');
  forgetNotified([]);
  assert.equal(lastNotified('held:a'), undefined, 'approved: forgotten, so a new hold is told again');
});

test('a phone subscribed to notifications is named so the owner can tell which device got the test', async () => {
  const { deviceName } = await import('../src/lib/push-notifications');
  assert.equal(deviceName('Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36'), 'HP Android · Chrome');
  assert.equal(deviceName('Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 SamsungBrowser/26.0 Chrome/122.0 Mobile Safari/537.36'), 'HP Android · Samsung Internet');
  assert.equal(deviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1'), 'iPhone · Safari');
  assert.equal(deviceName('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36 Edg/131.0'), 'PC Windows · Edge');
  assert.equal(deviceName(''), 'Perangkat · Browser');
});
