import assert from 'node:assert/strict';
import test from 'node:test';
import { createCipheriv, randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { finishBrowserPost } from '../src/lib/tiktok-direct-queue';

function seed(id: string) {
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS direct_job(id TEXT PRIMARY KEY, account TEXT, caption TEXT, due INTEGER,
      duration REAL, state TEXT, media BLOB, publish_id TEXT, next_check INTEGER DEFAULT 0, draft_id TEXT, open_id TEXT,
      posted_at INTEGER, attempts INTEGER DEFAULT 0, sent_at INTEGER, handed_at INTEGER, no_tiktok_schedule INTEGER DEFAULT 0,
      lease_token TEXT);
      CREATE TABLE IF NOT EXISTS direct_job_error(id TEXT PRIMARY KEY, code TEXT NOT NULL, log_id TEXT);`);
    db.prepare("INSERT INTO direct_job(id,account,due,duration,state,media,attempts,next_check,lease_token) VALUES(?,?,?,?,?,?,?,?,?)")
      .run(id, 'browser:main.gypsum', Date.now() - 1000, 8, 'posting', Buffer.from('x'), 3,
        Date.now() + 60_000, 'lease-token-caption-0123456789');
  } finally { db.close(); }
}
const errorOf = (id: string) => {
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  try { return { ...(db.prepare('SELECT code, log_id FROM direct_job_error WHERE id=?').get(id) as { code: string; log_id: string | null }) }; }
  finally { db.close(); }
};

test('caption failure stores step and letter counts, never caption text', t => {
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  process.env.ASKO_DB_PATH = join(mkdtempSync(join(tmpdir(), 'asiko-caption-')), 'db.sqlite');
  process.env.ASKO_STORAGE_KEY = '6'.repeat(64);
  // A readable legacy workspace (no slot decisions): without it finish
  // fails closed and the job parks in review (audit ketiga, Tinggi 1).
  {
    const profile = { name: 'Studio', persona: 'SELLER', category: 'Kuliner', address: '', hours: '' };
    const data = { profile, profiles: [{ ...profile, id: 'main' }], activeProfileId: 'main', drafts: [] };
    const db = new DatabaseSync(process.env.ASKO_DB_PATH);
    try {
      db.exec('CREATE TABLE IF NOT EXISTS workspace (id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, payload BLOB NOT NULL)');
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', Buffer.from(process.env.ASKO_STORAGE_KEY, 'hex'), iv);
      const body = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
      db.prepare('INSERT OR REPLACE INTO workspace VALUES (1,1,?)')
        .run(Buffer.concat([iv, cipher.getAuthTag(), body]));
    } finally { db.close(); }
  }

  seed('job-caption');
  assert.equal(finishBrowserPost('job-caption', {
    ok: false, code: 'caption_not_set', retry: true, step: 'caption',
    detail: 'tahap caption: caption terbaca 12 dari 500 huruf',
  }, Date.now(), 'lease-token-caption-0123456789'), true);
  assert.deepEqual(errorOf('job-caption'),
    { code: 'caption_not_set', log_id: 'tahap caption: caption terbaca 12 dari 500 huruf' });

  // A detail carrying caption text is refused; only the step is kept.
  seed('job-leak');
  assert.equal(finishBrowserPost('job-leak', {
    ok: false, code: 'caption_not_set', retry: true, step: 'caption',
    detail: 'isi caption rahasia pelanggan',
  }, Date.now(), 'lease-token-caption-0123456789'), true);
  assert.deepEqual(errorOf('job-leak'), { code: 'caption_not_set', log_id: 'tahap caption' });

  // Old connectors send no detail at all: still stored, detail empty.
  // (A finish without the lease token is refused; see integration tests.)
  seed('job-old');
  assert.equal(finishBrowserPost('job-old', { ok: false, code: 'caption_not_set', retry: true },
    Date.now(), 'lease-token-caption-0123456789'), true);
  assert.deepEqual(errorOf('job-old'), { code: 'caption_not_set', log_id: null });
});
