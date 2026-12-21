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
  BROWSER_POST_ATTEMPTS, BROWSER_POST_GAP_MS, SCHEDULE_HANDOVER_ATTEMPTS, BROWSER_POST_LEASE_MS, SCHEDULE_MAX_LEAD_MS, SCHEDULE_MIN_LEAD_MS, claimBrowserPost as claimRaw, directDraftVideo, enqueueDirectJob, finishBrowserPost as finishRaw, listDirectJobs, reschedulePost, retryBrowserPost, unpostedDraftIds,
} from '../src/lib/tiktok-direct-queue';

import { seedWorkspaceRow } from './seed-workspace';
// Lease tokens issued by claims in this file, presented on finish like
// the real connector does (PR #59 lease ownership).
const leases = new Map<string, string>();
function claimBrowserPost(accounts: string[], now?: number, options?: Parameters<typeof claimRaw>[2]) {
  const claimed = claimRaw(accounts, now, options);
  if (claimed) leases.set(claimed.id, claimed.leaseToken);
  return claimed;
}
function finishBrowserPost(id: string, result: Parameters<typeof finishRaw>[1], now?: number) {
  return finishRaw(id, result, now, leases.get(id) ?? null);
}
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
  seedWorkspaceRow([DRAFT]);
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

test('a browser post is handed out immediately once ready, once, back-to-back, and retried only before Post was pressed', t => {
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
  assert.equal(stateOf(first!.id)?.state, 'proof_pending'); // tanpa bukti link dibuka belum selesai
  const second = claimBrowserPost([account], now + 300_000 + 1000);
  assert.ok(second, 'next ready video uploads immediately, no artificial gap');
  assert.equal(second?.id, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
  // Failed before Post: retried automatically with backoff; after the
  // 3-attempt budget a fresh cycle starts an hour later (2026-12-19: the
  // owner is never asked to press "Coba posting lagi").
  let at = now + 300_000 + 1000;
  finishBrowserPost(second!.id, { ok: false, code: 'ui_changed_processing', retry: true }, at);
  assert.equal(stateOf(second!.id)?.state, 'scheduled');
  assert.equal(claimBrowserPost([account], at + 60_000), undefined);
  for (let attempt = 2; attempt <= 3; attempt++) {
    at += 20 * 60_000;
    assert.equal(claimBrowserPost([account], at)?.attempt, attempt);
    finishBrowserPost(second!.id, { ok: false, code: 'ui_changed_processing', retry: true }, at);
  }
  assert.equal(stateOf(second!.id)?.state, 'scheduled', 'budget spent: fresh auto-retry cycle, not owner review');
  assert.equal(stateOf(second!.id)?.error_code, 'ui_changed_processing');
  assert.equal(claimBrowserPost([account], at + 59 * 60_000), undefined, 'cycle backoff respected');
  assert.equal(claimBrowserPost([account], at + 61 * 60_000), undefined, 'overdue past grace: skipped, only manual owner retry');
  assert.equal(stateOf(second!.id)?.state, 'skipped');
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
  assert.equal(stateOf('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee')?.state, 'proof_pending'); // URL saja tanpa proof dibuka belum selesai
  assert.equal(worker.state.posted, 1);

  // A failure is reported with its code. Captcha before Post is retried
  // automatically with backoff (2026-12-19); only uncertain outcomes
  // wait, and those are verified against TikTok first.
  const other = browserAccountId('toko.lain');
  enqueueDirectJob('ffffffff-ffff-4fff-8fff-ffffffffffff', other, 'Kedua', Date.now() - 1000, 15, VIDEO, undefined, other);
  const failing = createWorker({ postAccounts: () => ['toko.lain'], canClaim: () => false,
    postVideo: async () => { throw Object.assign(new Error('captcha'), { code: 'captcha' }); } });
  failing.configure(origin, password);
  const failed = await failing.tick();
  assert.equal(failed.outcome, 'post_failed');
  assert.equal(failed.error, 'captcha');
  assert.equal(stateOf('ffffffff-ffff-4fff-8fff-ffffffffffff')?.state, 'scheduled', 'captcha pre-Post: auto-retry, no owner click');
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
  // (With TikTok's own scheduler it would be handed over now, for `later`: see the test below.)
  process.env.ASIKO_TIKTOK_SCHEDULE = '0';
  assert.equal(claimBrowserPost([account], now), undefined, 'not before the new time');
  assert.equal(claimBrowserPost([account], later)?.id, id);
  delete process.env.ASIKO_TIKTOK_SCHEDULE;
  // A post that stopped (in review) can be moved too, and its reason is cleared.
  assert.ok(finishBrowserPost(id, { ok: false, code: 'product_not_attached', retry: false }, later + 1000));
  assert.ok(unpostedDraftIds(later + 2000).has(DRAFT));
  assert.ok(reschedulePost(DRAFT, later + 86_400_000));
  assert.equal(stateOf(id)?.error_code ?? null, null);
  assert.equal(reschedulePost('99999999-9999-4999-8999-999999999999', later), false, 'no video for that draft');
});

test('a finished video is handed to TikTok\'s own scheduler; media kept until link proof lands', t => {
  env(t);
  const account = browserAccountId('diana.livina');
  const now = Date.parse('2026-12-06T05:00:00Z');
  const due = Date.parse('2026-12-07T12:02:00Z'); // 19:02 WIB tomorrow: TikTok takes 5-minute steps
  const id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  enqueueDirectJob(id, account, 'Caption #mukena', due, 10, VIDEO, DRAFT, account);
  const claim = claimBrowserPost([account], now);
  assert.equal(claim?.id, id, 'claimed as soon as it is ready, long before its time');
  assert.equal(claim?.scheduleAt, Date.parse('2026-12-07T12:05:00Z'), 'rounded up to the next 5 minutes');
  assert.ok(finishBrowserPost(id, { ok: true, scheduled: true }, now + 120_000));
  const row = (listDirectJobs() as unknown as { id: string }[]).find(job => job.id === id) as unknown as { state: string; due: number; has_media: number };
  assert.equal(row.state, 'TIKTOK_SCHEDULED');
  assert.equal(row.due, Date.parse('2026-12-07T12:05:00Z'), 'Asiko shows the time TikTok has');
  assert.equal(row.has_media, 1, 'media kept until opened-link proof after airtime');
  assert.ok(directDraftVideo(DRAFT), 'media retained for proof caption');
  assert.equal(claimBrowserPost([account], due + 60_000), undefined, 'proof claim needs verify capability, never a second post');
  const proofClaim = claimBrowserPost([account], due + 10 * 60_000, { verify: true, connectorRelease: 2026122004 }) as unknown as { verify?: boolean; proofOnly?: boolean };
  assert.equal(proofClaim?.verify, true); assert.equal(proofClaim?.proofOnly, true);
  assert.ok(unpostedDraftIds(due + 3600_000).has(DRAFT), 'listed until link proof lands');
});

test('only times TikTok can schedule are handed over; when TikTok Studio cannot, it is posted at its time as before', t => {
  env(t);
  const account = browserAccountId('diana.livina');
  const now = Date.parse('2026-12-06T05:00:00Z');
  const soon = 'f1111111-1111-4111-8111-111111111111', far = 'f2222222-2222-4222-8222-222222222222', later = 'f3333333-3333-4333-8333-333333333333';
  enqueueDirectJob(soon, account, 'a', now + SCHEDULE_MIN_LEAD_MS - 60_000, 10, VIDEO, undefined, account);
  enqueueDirectJob(far, account, 'b', now + SCHEDULE_MAX_LEAD_MS + 60_000, 10, VIDEO, undefined, account);
  assert.equal(claimBrowserPost([account], now), undefined, 'too close (posted at its time) or too far (TikTok allows 10 days)');
  enqueueDirectJob(later, account, 'c', now + 2 * 86_400_000, 10, VIDEO, undefined, account);
  const claim = claimBrowserPost([account], now)!;
  assert.equal(claim.id, later);
  // TikTok Studio offered no schedule (page changed, or not for this video): nothing was posted.
  assert.ok(finishBrowserPost(later, { ok: false, code: 'schedule_unavailable', retry: false }, now + 60_000));
  const row = () => (listDirectJobs() as unknown as { id: string }[]).find(job => job.id === later) as unknown as { state: string; due: number; error_code: string | null };
  assert.equal(row().state, 'scheduled');
  // An hour on, only the close video is taken (posted at its time); the one TikTok could not schedule waits.
  const close = claimBrowserPost([account], now + 3600_000);
  assert.equal(close?.id, soon, 'due video first');
  assert.equal(close?.scheduleAt, undefined);
  finishBrowserPost(soon, { ok: true }, now + 3600_000);
  // The far video has entered TikTok's 10-day window meanwhile and is
  // handed over first (its due is the next hand-over); finish it, then
  // one schedule_unavailable hiccup retries the TikTok hand-over.
  const farClaim = claimBrowserPost([account], now + 3600_000 + 5 * 60_000);
  assert.equal(farClaim?.id, far, 'far video enters the schedule window');
  finishBrowserPost(far, { ok: true, scheduled: true }, now + 3600_000 + 5 * 60_000);
  const retry = claimBrowserPost([account], now + 3600_000 + 5 * 60_000);
  assert.equal(retry?.id, later, 'schedule hand-over retried automatically');
  assert.ok(retry?.scheduleAt, 'retried as a TikTok schedule, not posted early');
  finishBrowserPost(later, { ok: false, code: 'schedule_unavailable', step: 'schedule_option' }, now + 3600_000 + 5 * 60_000);
  const retry2 = claimBrowserPost([account], now + 3600_000 + 15 * 60_000);
  assert.equal(retry2?.id, later);
  finishBrowserPost(later, { ok: false, code: 'schedule_unavailable', step: 'schedule_option' }, now + 3600_000 + 15 * 60_000);
  const atTime = claimBrowserPost([account], now + 2 * 86_400_000);
  assert.equal(atTime?.id, later, 'after retries, posted from the window at its time');
  assert.equal(atTime?.scheduleAt, undefined, 'posted, not scheduled');
  // A hand-over that keeps failing before anything was sent also ends up posted at its time, never early.
  const again = 'f4444444-4444-4444-8444-444444444444';
  enqueueDirectJob(again, account, 'd', now + 4 * 86_400_000, 10, VIDEO, undefined, account);
  let at = now + 2 * 86_400_000 + BROWSER_POST_GAP_MS + 60_000;
  finishBrowserPost(later, { ok: true }, at - BROWSER_POST_GAP_MS - 1);
  for (let attempt = 1; attempt <= SCHEDULE_HANDOVER_ATTEMPTS; attempt++) {
    const next = claimBrowserPost([account], at);
    assert.equal(next?.id, again, 'attempt ' + attempt);
    assert.ok(next?.scheduleAt);
    finishBrowserPost(again, { ok: false, code: 'ui_changed_processing', retry: true }, at);
    at += 61 * 60_000;
  }
  const cycle = claimBrowserPost([account], at);
  assert.equal(cycle?.id, again, 'audit 20 Des: budget habis memulai siklus hand-over baru, tidak parkir sampai jam tayang');
  assert.ok(cycle?.scheduleAt, 'siklus baru tetap schedule native, bukan posting dini');
  finishBrowserPost(again, { ok: false, code: 'schedule_unavailable' }, at);
  const atDue = claimBrowserPost([account], now + 4 * 86_400_000);
  assert.equal(atDue?.id, again, 'posted at its time');
  assert.equal(atDue?.scheduleAt, undefined, 'posted, not scheduled, at due time');
});
