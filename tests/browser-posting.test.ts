import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { POST as jobAction } from '../src/app/api/connector/jobs/route';
import { GET as postVideo } from '../src/app/api/connector/post-video/route';
import { createWorker } from '../connector/connector-worker.mjs';
import { browserAccountId, listBrowserAccounts, recordBrowserAccounts } from '../src/lib/browser-tiktok';
import { activeTikTokAccountId, listTikTokAccounts, tiktokAccountId, tiktokAccountIds, tiktokStatus } from '../src/lib/tiktok';
import {
  BROWSER_POST_GAP_MS, BROWSER_POST_LEASE_MS, claimBrowserPost, enqueueDirectJob, finishBrowserPost, listDirectJobs, reschedulePost, retryBrowserPost, unpostedDraftIds,
} from '../src/lib/tiktok-direct-queue';

const VIDEO = Buffer.from('00000020ftypisom' + 'x'.repeat(64));
const DRAFT = '11111111-1111-4111-8111-111111111111';

function env(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'asko-browser-post-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  const password = 'test-password-that-is-long-enough-1234';
  Object.assign(process.env, { ASKO_PRIVATE_ORIGIN: 'https://asko.example', ASKO_DB_PATH: join(dir, 'test.sqlite'), ASKO_STORAGE_KEY: '0'.repeat(64),
    ASKO_PRIVATE_PASSWORD: password });
  delete process.env.TIKTOK_CLIENT_KEY;
  return { password };
}
const stateOf = (id: string) => (listDirectJobs() as { id: string; state: string; error_code: string | null }[]).find(item => item.id === id);

test('a TikTok account signed in to a connector Chrome window becomes an account Asiko posts to, without the TikTok API', t => {
  env(t);
  assert.deepEqual(recordBrowserAccounts('VM-18-187', [{ profileId: 'vps-1', username: 'diana.livina', displayName: 'Diana' },
    { profileId: 'x', username: 'not a username!' }, { profileId: '../bad', username: 'ok_name' }]), ['browser:diana.livina']);
  assert.equal(listBrowserAccounts().length, 1);
  assert.deepEqual(tiktokAccountIds(), ['browser:diana.livina']);
  // No account chosen yet and none connected through the API: the reported one is the one worked on.
  assert.equal(activeTikTokAccountId(), 'browser:diana.livina');
  assert.equal(tiktokAccountId(), 'browser:diana.livina');
  // Connected even though TikTok's API is not configured at all on this server.
  assert.equal(tiktokStatus(), 'connected');
});

test('the dashboard lists the Chrome account next to API accounts', async t => {
  env(t);
  recordBrowserAccounts('VM-18-187', [{ profileId: 'vps-1', username: '@Diana.Livina' }]);
  const accounts = await listTikTokAccounts();
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].openId, 'browser:diana.livina');
  assert.equal(accounts[0].username, 'Diana.Livina');
  assert.equal(accounts[0].canPublish, true);
  assert.equal((accounts[0] as { browser?: boolean }).browser, true);
});

test('a browser post is handed out at its time, once, spaced from the previous post, and retried only before Post was pressed', t => {
  env(t);
  const account = browserAccountId('diana.livina');
  const now = Date.parse('2026-12-04T12:00:00Z');
  assert.ok(enqueueDirectJob('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', account, 'Caption satu #mukena', now, 15, VIDEO, DRAFT, account));
  assert.ok(enqueueDirectJob('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', account, 'Caption dua', now + 60_000, 15, VIDEO, undefined, account));
  assert.equal(claimBrowserPost([account], now - 1000), undefined, 'not before its time');
  assert.equal(claimBrowserPost(['browser:someone.else'], now), undefined, 'only to the connector that has the account');
  const first = claimBrowserPost([account], now);
  assert.equal(first?.id, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  assert.equal(first?.caption, 'Caption satu #mukena');
  assert.equal(claimBrowserPost([account], now + 120_000), undefined, 'one post at a time per account');
  assert.ok(finishBrowserPost(first!.id, { ok: true, url: 'https://www.tiktok.com/@diana.livina/video/123' }, now + 300_000));
  assert.equal(stateOf(first!.id)?.state, 'PUBLISH_COMPLETE');
  assert.equal(claimBrowserPost([account], now + 300_000 + BROWSER_POST_GAP_MS - 1000), undefined, 'spaced from the previous post');
  const second = claimBrowserPost([account], now + 300_000 + BROWSER_POST_GAP_MS);
  assert.equal(second?.id, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
  // Failed before Post: tried again 20 minutes later, at most three times, then left for the owner.
  let at = now + 300_000 + BROWSER_POST_GAP_MS;
  finishBrowserPost(second!.id, { ok: false, code: 'ui_changed_processing', retry: true }, at);
  assert.equal(stateOf(second!.id)?.state, 'scheduled');
  assert.equal(claimBrowserPost([account], at + 60_000), undefined);
  for (let attempt = 2; attempt <= 3; attempt++) {
    at += 20 * 60_000;
    assert.equal(claimBrowserPost([account], at)?.attempt, attempt);
    finishBrowserPost(second!.id, { ok: false, code: 'ui_changed_processing', retry: true }, at);
  }
  assert.equal(stateOf(second!.id)?.state, 'review');
  assert.equal(stateOf(second!.id)?.error_code, 'ui_changed_processing');
});

test('a post that may already be on TikTok is never posted again by itself', t => {
  env(t);
  const account = browserAccountId('diana.livina');
  const now = Date.parse('2026-12-04T12:00:00Z');
  enqueueDirectJob('cccccccc-cccc-4ccc-8ccc-cccccccccccc', account, 'Caption', now, 15, VIDEO, DRAFT, account);
  const lost = claimBrowserPost([account], now)!;
  assert.equal(lost.id, 'cccccccc-cccc-4ccc-8ccc-cccccccccccc');
  // The connector restarted halfway: the claim runs out and the post waits for the owner.
  assert.equal(claimBrowserPost([account], now + BROWSER_POST_LEASE_MS + 1), undefined);
  assert.equal(stateOf(lost.id)?.state, 'review');
  assert.equal(stateOf(lost.id)?.error_code, 'browser_post_interrupted');
  assert.equal(finishBrowserPost(lost.id, { ok: true }, now + BROWSER_POST_LEASE_MS + 2), false, 'a late report changes nothing');
  // "Coba posting lagi" from the dashboard.
  assert.ok(retryBrowserPost(DRAFT, now + 3 * 3600_000));
  assert.equal(stateOf(lost.id)?.state, 'scheduled');
  assert.equal(claimBrowserPost([account], now + 3 * 3600_000)?.id, lost.id);
});

test('the connector worker claims a due post, downloads the video, posts it and reports the result', async t => {
  const { password } = env(t);
  const origin = 'https://asko.example';
  t.mock.method(globalThis, 'fetch', (async (input: URL | Request | string, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    assert.ok(url.startsWith(origin));
    const request = new Request(url, { method: init?.method ?? 'GET', headers: new Headers(init?.headers), body: init?.body });
    return url.includes('/api/connector/post-video') ? postVideo(request) : jobAction(request);
  }) as unknown as typeof fetch);
  const account = browserAccountId('diana.livina');
  enqueueDirectJob('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', account, 'Mukena adem #mukena', Date.now() - 1000, 15, VIDEO, undefined, account);
  const seen: { job: { username: string; caption: string; privacy: string }; bytes: number }[] = [];
  const worker = createWorker({
    postAccounts: () => ['diana.livina'],
    postVideo: async (job: { username: string; caption: string; privacy: string }, bytes: Uint8Array) => { seen.push({ job, bytes: bytes.length }); return { url: 'https://www.tiktok.com/@diana.livina/video/99' }; },
    canClaim: () => false,
  });
  worker.configure(origin, password);
  const outcome = await worker.tick();
  assert.equal(outcome.outcome, 'posted');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].bytes, VIDEO.length);
  assert.equal(seen[0].job.username, 'diana.livina');
  assert.equal(seen[0].job.caption, 'Mukena adem #mukena');
  assert.equal(seen[0].job.privacy, 'private', 'a video without a draft (scheduled by hand) is a private test');
  assert.equal(stateOf('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee')?.state, 'PUBLISH_COMPLETE');
  assert.equal(worker.state.posted, 1);

  // A failure is reported with its code. Without `retry` (it may have happened after "Post") it waits for the owner.
  const other = browserAccountId('toko.lain');
  enqueueDirectJob('ffffffff-ffff-4fff-8fff-ffffffffffff', other, 'Kedua', Date.now() - 1000, 15, VIDEO, undefined, other);
  const failing = createWorker({ postAccounts: () => ['toko.lain'], canClaim: () => false,
    postVideo: async () => { throw Object.assign(new Error('captcha'), { code: 'captcha' }); } });
  failing.configure(origin, password);
  const failed = await failing.tick();
  assert.equal(failed.outcome, 'post_failed');
  assert.equal(failed.error, 'captcha');
  assert.equal(stateOf('ffffffff-ffff-4fff-8fff-ffffffffffff')?.state, 'review');
  assert.equal(failing.state.lastError, 'posting: captcha');
});

test('a finished video that missed its time is moved to a new time and posted then, never earlier', t => {
  env(t);
  const account = browserAccountId('diana.livina');
  const now = Date.parse('2026-12-06T03:28:00Z');
  const id = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  enqueueDirectJob(id, account, 'Caption', now - 90 * 60_000, 10, VIDEO, DRAFT, account);
  // Nothing could post it at 09:00: it is listed as finished but not posted.
  assert.ok(unpostedDraftIds(now).has(DRAFT));
  const later = now + 4 * 3600_000;
  assert.ok(reschedulePost(DRAFT, later));
  assert.equal(stateOf(id)?.state, 'scheduled');
  assert.ok(!unpostedDraftIds(now).has(DRAFT), 'waiting for its new time');
  assert.equal(claimBrowserPost([account], now), undefined, 'not before the new time');
  assert.equal(claimBrowserPost([account], later)?.id, id);
  // A post that stopped (in review) can be moved too, and its reason is cleared.
  assert.ok(finishBrowserPost(id, { ok: false, code: 'product_not_attached', retry: false }, later + 1000));
  assert.ok(unpostedDraftIds(later + 2000).has(DRAFT));
  assert.ok(reschedulePost(DRAFT, later + 86_400_000));
  assert.equal(stateOf(id)?.error_code ?? null, null);
  assert.equal(reschedulePost('99999999-9999-4999-8999-999999999999', later), false, 'no video for that draft');
});
