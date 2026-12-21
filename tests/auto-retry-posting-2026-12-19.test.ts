import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { browserAccountId } from '../src/lib/browser-tiktok';
import {
  BROWSER_POST_LEASE_MS, VERIFY_ATTEMPTS, claimBrowserPost, enqueueDirectJob,
  finishBrowserPost, finishBrowserVerify, listDirectJobs,
} from '../src/lib/tiktok-direct-queue';
import { captionNeedle, presenceInText } from '../connector/tiktok-poster.mjs';
import { seedWorkspaceRow } from './seed-workspace';

const VIDEO = Buffer.from('00000020ftypisom' + 'x'.repeat(64));
const DRAFT = '11111111-1111-4111-8111-111111111111';
const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');

function env(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'asko-auto-retry-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  Object.assign(process.env, {
    ASKO_PRIVATE_ORIGIN: 'https://asko.example',
    ASKO_DB_PATH: join(dir, 'test.sqlite'),
    ASKO_STORAGE_KEY: '0'.repeat(64),
    ASKO_PRIVATE_PASSWORD: 'test-password-that-is-long-enough-1234',
  });
  seedWorkspaceRow([DRAFT]);
}
const rowOf = (id: string) => (listDirectJobs() as unknown as {
  id: string; state: string; error_code: string | null;
  attempts: number | null; verify_attempts: number | null; next_check: number | null;
}[]).find(item => item.id === id);

test('pre-Post product failure retries by itself, no owner click (Mukena/Sepatu 2026-12-19)', t => {
  env(t);
  const account = browserAccountId('diana.livina');
  const now = Date.parse('2026-12-19T02:00:00Z');
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  enqueueDirectJob(id, account, 'Mukena Safwah adem', now, 10, VIDEO, DRAFT, account);
  const claim = claimBrowserPost([account], now, { verify: true })!;
  // Older connector labelled product steps retry:false; Post was never
  // pressed, so the server must still requeue it automatically.
  assert.ok(finishBrowserPost(id, { ok: false, code: 'product_not_found', retry: false, step: 'product_pick' }, now + 60_000, claim.leaseToken));
  assert.equal(rowOf(id)?.state, 'scheduled');
  assert.equal(rowOf(id)?.next_check, now + 60_000 + 5 * 60_000, 'first backoff 5 minutes');
  assert.equal(claimBrowserPost([account], now + 60_000, { verify: true }), undefined, 'backoff respected');
  assert.equal(claimBrowserPost([account], now + 6 * 60_000, { verify: true })?.id, id, 'retried without owner');
});

test('uncertain outcome is verified against TikTok before any repost; absent requeues itself', t => {
  env(t);
  const account = browserAccountId('diana.livina');
  const now = Date.parse('2026-12-19T02:00:00Z');
  const id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  enqueueDirectJob(id, account, 'Sepatu flat elegan buat harian', now, 10, VIDEO, DRAFT, account);
  claimBrowserPost([account], now, { verify: true });
  // Connector restarted halfway: lease expires, outcome uncertain.
  assert.equal(claimBrowserPost([account], now + BROWSER_POST_LEASE_MS + 1, { verify: true }), undefined,
    'grace period before verifying');
  assert.equal(rowOf(id)?.state, 'review');
  assert.equal(rowOf(id)?.error_code, 'browser_post_interrupted');
  // An old connector without verify capability is never handed the job:
  // it would download and post it again blind (double post).
  assert.equal(claimBrowserPost([account], now + BROWSER_POST_LEASE_MS + 3 * 60_000), undefined);
  const verify = claimBrowserPost([account], now + BROWSER_POST_LEASE_MS + 3 * 60_000, { verify: true })!;
  assert.equal(verify.id, id);
  assert.equal((verify as { verify?: boolean }).verify, true);
  assert.equal(rowOf(id)?.state, 'verifying');
  assert.ok(finishBrowserVerify(id, 'absent', undefined, now + BROWSER_POST_LEASE_MS + 4 * 60_000, verify.leaseToken));
  assert.equal(rowOf(id)?.state, 'scheduled', 'proven absent: requeued by itself');
  assert.equal(rowOf(id)?.error_code, 'verify_absent_retry');
  const repost = claimBrowserPost([account], now + BROWSER_POST_LEASE_MS + 5 * 60_000 + 1000, { verify: true });
  assert.equal(repost?.id, id);
  assert.equal((repost as { verify?: boolean }).verify, undefined, 'normal post claim again');
});

test('verify found settles without repost; unknown backs off and only escalates after the budget', t => {
  env(t);
  const account = browserAccountId('diana.livina');
  const now = Date.parse('2026-12-19T02:00:00Z');
  const found = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  enqueueDirectJob(found, account, 'Gamis jasmine rayon premium', now, 10, VIDEO, DRAFT, account);
  const claim = claimBrowserPost([account], now, { verify: true })!;
  finishBrowserPost(found, { ok: false, code: 'publication_uncertain', retry: false }, now + 60_000, claim.leaseToken);
  assert.equal(rowOf(found)?.state, 'review');
  const verify = claimBrowserPost([account], now + 3 * 60_000, { verify: true, connectorRelease: 2026122102 })!;
  assert.ok(finishBrowserVerify(found, 'found_posted', 'https://www.tiktok.com/@diana.livina/video/1234567890', now + 4 * 60_000, verify.leaseToken,
    { url: 'https://www.tiktok.com/@diana.livina/video/1234567890', accountVerified: true, captionVerified: true, productVerified: true, aiLabelVerified: true, contentCheckVerified: true }));
  assert.equal(rowOf(found)?.state, 'PUBLISH_COMPLETE');
  assert.equal(claimBrowserPost([account], now + 3600_000, { verify: true }), undefined, 'never reposted');

  const unknown = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  enqueueDirectJob(unknown, account, 'Jas hujan syari panjang', now, 10, VIDEO, undefined, account);
  const claim2 = claimBrowserPost([account], now, { verify: true })!;
  finishBrowserPost(unknown, { ok: false, code: 'captcha_after_post', retry: false }, now + 60_000, claim2.leaseToken);
  let at = now + 3 * 60_000;
  for (let attempt = 1; attempt <= VERIFY_ATTEMPTS; attempt++) {
    const check = claimBrowserPost([account], at, { verify: true });
    assert.equal(check?.id, unknown, `verify attempt ${attempt}`);
    assert.ok(finishBrowserVerify(unknown, 'unknown', undefined, at + 1000, check!.leaseToken));
    assert.equal(rowOf(unknown)?.state, 'review');
    at = (rowOf(unknown)?.next_check ?? at) + 1000;
  }
  assert.equal(rowOf(unknown)?.verify_attempts, VERIFY_ATTEMPTS);
  assert.equal(claimBrowserPost([account], at + 3600_000, { verify: true }), undefined,
    'budget exhausted: stays in review for the owner, the only escalation');
});

test('caption needle identifies the video in TikTok Studio lists', () => {
  const needle = captionNeedle('Mukena Safwah Rayon Premium adem banget buat tarawih #mukena #fyp\nBaris kedua');
  assert.ok(needle.length >= 12 && !needle.includes('#'));
  assert.ok(presenceInText('... Mukena Safwah Rayon Premium adem banget buat tarawih ...', needle));
  assert.equal(presenceInText('Mukena Safwah Rayon Premium adem banget…', needle), false, '6 kata template tidak cukup bukti video ini');
  assert.equal(presenceInText('Sepatu flat wanita elegan', needle), false);
  assert.equal(presenceInText('apa pun', 'pendek'), false, 'too-short needle never proves presence');
});

test('dashboard no longer asks the owner to execute auto-retry videos', () => {
  const workspace = read('src/components/workspace.tsx');
  assert.match(workspace, /Konten yang terlewat dilewati otomatis dan tidak di-retry sistem/);
  assert.match(workspace, /Dicoba lagi otomatis/);
  assert.match(workspace, /owner&&<div className="missed-actions">/);
  const scheduler = read('src/lib/production-scheduler.ts');
  assert.match(scheduler, /autoRetry\?\.owner/);
  const health = read('src/lib/production-health.ts');
  assert.match(health, /dicoba lagi otomatis/);
  assert.doesNotMatch(health, /tombol “Coba posting lagi” ada di Beranda/);
  assert.equal(read('connector/VERSION').trim(), '2026122102');
  assert.match(read('connector/brief-version.mjs'), /storyboard-window-21des-v37/);
  assert.match(read('src/lib/connector-brief.ts'), /2026122102/);
});
