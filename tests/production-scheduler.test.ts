import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createCipheriv, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const storageKey = 'a'.repeat(64);
const draftId = '11111111-1111-4111-8111-111111111111';
const brief = { title: 'Kopi Susu Aren', persona: 'SELLER', goal: 'Kenalkan', audience: 'Pekerja', tone: 'Ramah', duration: '10',
  restrictions: '-', cadence: 'Harian', cta: 'Keranjang kuning' } as const;

async function setup(t: { after: (fn: () => void) => void }, scheduledAt: string | undefined, profileEnabled = true) {
  const dir = mkdtempSync(join(tmpdir(), 'asko-scheduler-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  Object.assign(process.env, { ASKO_DB_PATH: join(dir, 'test.sqlite'), ASKO_STORAGE_KEY: storageKey });
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  db.exec('CREATE TABLE workspace (id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, payload BLOB NOT NULL)');
  const data = {
    profile: { name: 'Studio', persona: 'SELLER', category: 'Kuliner', address: '', hours: '' },
    drafts: [{ id: draftId, brief, caption: 'Caption uji', ...(scheduledAt ? { scheduledAt } : {}), tiktokAccountId: 'acc-1' }],
    productionProfiles: [{ accountId: 'acc-1', videosPerDay: 1, duration: '10', resolution: '720p', recommendedTimes: ['19:00'], enabled: profileEnabled }],
  };
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(storageKey, 'hex'), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
  db.prepare('INSERT INTO workspace VALUES (1,1,?)').run(Buffer.concat([iv, cipher.getAuthTag(), body]));
  db.close();
  const { autoEnqueueScheduledDrafts } = await import('../src/lib/production-scheduler');
  const { listConnectorJobs } = await import('../src/lib/connector-jobs');
  return { autoEnqueueScheduledDrafts, listConnectorJobs };
}

test('a scheduled brief with an enabled profile is queued for production by itself', async t => {
  const { autoEnqueueScheduledDrafts, listConnectorJobs } = await setup(t, new Date(Date.now() + 3_600_000).toISOString());
  assert.equal(autoEnqueueScheduledDrafts().created, 1);
  const jobs = listConnectorJobs();
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].draftId, draftId);
  assert.equal(jobs[0].state, 'queued');
  assert.equal(jobs[0].duration, 10);
});

test('auto-enqueue is idempotent', async t => {
  const { autoEnqueueScheduledDrafts, listConnectorJobs } = await setup(t, new Date(Date.now() + 3_600_000).toISOString());
  assert.equal(autoEnqueueScheduledDrafts().created, 1, 'first pass queues it');
  assert.equal(autoEnqueueScheduledDrafts().created, 0, 'second pass leaves the live job alone');
  assert.equal(listConnectorJobs().length, 1);
});

test('a brief without a posting time is never queued', async t => {
  const { autoEnqueueScheduledDrafts, listConnectorJobs } = await setup(t, undefined);
  assert.equal(autoEnqueueScheduledDrafts().created, 0);
  assert.equal(listConnectorJobs().length, 0);
});

test('a brief whose posting time has passed is moved to the next slot and then rendered, not dropped', async t => {
  const { autoEnqueueScheduledDrafts, listConnectorJobs } = await setup(t, new Date(Date.now() - 60_000).toISOString());
  assert.equal(autoEnqueueScheduledDrafts().created, 1, 'the late brief is still produced');
  assert.equal(listConnectorJobs().length, 1);
  // The stored draft now points at a future time, so the video is published at the next recommended slot.
  const { DatabaseSync } = await import('node:sqlite');
  const { createDecipheriv } = await import('node:crypto');
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  const row = db.prepare('SELECT version, payload FROM workspace WHERE id=1').get() as { version: number; payload: Uint8Array };
  const bytes = Buffer.from(row.payload);
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(storageKey, 'hex'), bytes.subarray(0, 12));
  decipher.setAuthTag(bytes.subarray(12, 28));
  const stored = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8')) as { drafts: { scheduledAt: string }[] };
  db.close();
  assert.ok(Date.parse(stored.drafts[0].scheduledAt) > Date.now(), 'the posting time is in the future again');
  assert.equal(row.version, 2, 'the move is one new workspace version');
});

test('a disabled production profile keeps its briefs out of the queue', async t => {
  const { autoEnqueueScheduledDrafts, listConnectorJobs } = await setup(t, new Date(Date.now() + 3_600_000).toISOString(), false);
  assert.equal(autoEnqueueScheduledDrafts().created, 0);
  assert.equal(listConnectorJobs().length, 0);
});