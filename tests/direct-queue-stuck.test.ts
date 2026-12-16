import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { seedWorkspaceRow } from './seed-workspace';

test('an API post that never gets an answer goes to review with a reason, and "Coba posting lagi" starts it afresh', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'asko-stuck-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  Object.assign(process.env, { ASKO_DB_PATH: join(dir, 'db.sqlite'), ASKO_STORAGE_KEY: 'c'.repeat(64) });
  seedWorkspaceRow(['d01d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1','d11d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1','d21d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1','d31d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1']);
  const { enqueueDirectJob, listDirectJobs, retryPost, sweepStuckPosts, SEND_LEASE_MS, STATUS_GIVE_UP_MS } = await import('../src/lib/tiktok-direct-queue');
  const now = Date.parse('2026-12-05T12:00:00Z');
  const ids = ['e1e1e1e1-e1e1-4e1e-8e1e-e1e1e1e1e1e1', 'e2e2e2e2-e2e2-4e2e-8e2e-e2e2e2e2e2e2', 'e3e3e3e3-e3e3-4e3e-8e3e-e3e3e3e3e3e3', 'e4e4e4e4-e4e4-4e4e-8e4e-e4e4e4e4e4e4'];
  ids.forEach((id, n) => assert.ok(enqueueDirectJob(id, n === 3 ? 'browser:riwa' : 'tt-1', 'c', now - 1000, 10, Buffer.from('v'), 'd' + n + '1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1', 'tt-1')));
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  const set = (id: string, sql: string, ...values: (string | number | null)[]) => db.prepare(`UPDATE direct_job SET ${sql} WHERE id=?`).run(...values, id);
  set(ids[0], "state='sending', sent_at=?", now - SEND_LEASE_MS - 1);            // server restarted mid-upload
  set(ids[1], "state='sending', sent_at=?", now - 60_000);                       // still uploading
  set(ids[2], "state='processing', publish_id='tts:c:v', sent_at=?", now - STATUS_GIVE_UP_MS - 1); // TikTok never answered
  set(ids[3], "state='posting'");                                                // the browser path has its own lease
  assert.equal(sweepStuckPosts(now), 2);
  const state = (id: string) => (listDirectJobs() as { id: string; state: string; error_code: string | null }[]).find(item => item.id === id)!;
  assert.deepEqual([state(ids[0]).state, state(ids[0]).error_code], ['review', 'publication_uncertain']);
  assert.equal(state(ids[1]).state, 'sending', 'a send in progress is left alone');
  assert.deepEqual([state(ids[2]).state, state(ids[2]).error_code], ['review', 'post_status_unknown']);
  assert.equal(state(ids[3]).state, 'posting');

  // "Coba posting lagi" works for TikTok Shop / API posts too: a clean start, without the old publish id.
  assert.equal(retryPost('d21d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1', now), true);
  const row = db.prepare('SELECT state, publish_id, sent_at FROM direct_job WHERE id=?').get(ids[2]) as { state: string; publish_id: string | null; sent_at: number | null };
  assert.deepEqual({ ...row }, { state: 'scheduled', publish_id: null, sent_at: null });
  assert.equal(state(ids[2]).error_code, null);
  assert.equal(retryPost('d11d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1', now), false, 'a post still being sent cannot be retried');
  db.close();
});
