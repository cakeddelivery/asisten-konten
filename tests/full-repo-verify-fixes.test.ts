import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { GET as bundle } from '../src/app/api/connector/bundle/route';
import { GET as postVideo } from '../src/app/api/connector/post-video/route';
import { GET as productPhoto } from '../src/app/api/connector/product-photo/route';
import { claimBrowserPost, enqueueDirectJob } from '../src/lib/tiktok-direct-queue';
import { createConnectorJob, claimConnectorJob } from '../src/lib/connector-jobs';
import { safeFailCode } from '../src/lib/connector-resources';
import { seedWorkspaceRow } from './seed-workspace';

// Regressions from the full-repo verification of PR #59 (2026-12-16):
// routes outside the audit subset must carry the release and enforce the
// lease the connector already sends.
function env(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'asko-verify-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  const password = 'test-password-that-is-long-enough-1234';
  Object.assign(process.env, { ASKO_PRIVATE_ORIGIN: 'https://asko.example',
    ASKO_DB_PATH: join(dir, 'test.sqlite'), ASKO_STORAGE_KEY: '0'.repeat(64),
    ASKO_PRIVATE_PASSWORD: password });
  const auth = { authorization: 'Basic ' + Buffer.from('owner:' + password).toString('base64') };
  return { auth };
}

test('bundle ?version=1 answers version and release, so maintenance can compare', async t => {
  const { auth } = env(t);
  const response = await bundle(new Request('https://asko.example/api/connector/bundle?version=1', { headers: auth }));
  assert.equal(response.status, 200);
  const body = await response.json() as { version?: string; release?: number };
  assert.match(body.version ?? '', /^[0-9a-f]{16}$/);
  assert.equal(body.release, Number(readFileSync(join(process.cwd(), 'connector/VERSION'), 'utf8').trim()));
});

test('post-video only serves the lease owner who claimed the post', t => {
  const { auth } = env(t);
  seedWorkspaceRow();
  const account = 'browser:diana.livina';
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  enqueueDirectJob(id, account, 'Caption', Date.now() - 1000, 15,
    Buffer.from('00000020ftypisom' + 'x'.repeat(64)), undefined, account);
  const claimed = claimBrowserPost([account])!;
  assert.equal(claimed.id, id);
  return (async () => {
    const noLease = await postVideo(new Request(
      'https://asko.example/api/connector/post-video?id=' + id, { headers: auth }));
    assert.equal(noLease.status, 404, 'no lease header, no video');
    const wrong = await postVideo(new Request(
      'https://asko.example/api/connector/post-video?id=' + id,
      { headers: { ...auth, 'x-asko-lease': 'wrong-lease-token-0123456789' } }));
    assert.equal(wrong.status, 404, 'another owner\'s lease gets nothing');
    const ok = await postVideo(new Request(
      'https://asko.example/api/connector/post-video?id=' + id,
      { headers: { ...auth, 'x-asko-lease': claimed.leaseToken } }));
    assert.equal(ok.status, 200);
  })();
});

test('product-photo only serves the lease owner who claimed the render', async t => {
  const { auth } = env(t);
  const draftId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  seedWorkspaceRow([draftId]);
  const { id } = createConnectorJob(draftId, 8, '720p', ['sesi-a']);
  const claimed = claimConnectorJob()!;
  assert.equal(claimed.id, id);
  const noLease = await productPhoto(new Request(
    'https://asko.example/api/connector/product-photo?id=' + id, { headers: auth }));
  assert.equal(noLease.status, 409, 'no lease header is refused, not served');
  const withLease = await productPhoto(new Request(
    'https://asko.example/api/connector/product-photo?id=' + id,
    { headers: { ...auth, 'x-asko-lease': claimed.leaseToken } }));
  assert.equal(withLease.status, 404, 'the owner passes the lease gate (no photo stored)');
});

test('TikTok Studio step codes survive fail-code sanitising', () => {
  for (const step of ['processing', 'upload', 'caption', 'post', 'ai_label', 'product_next']) {
    assert.equal(safeFailCode('ui_changed_' + step, 'browser_post_failed'), 'ui_changed_' + step);
  }
  assert.equal(safeFailCode('ui_changed_secret_chunk', 'browser_post_failed'), 'browser_post_failed',
    'unknown steps still collapse to the fallback');
});
