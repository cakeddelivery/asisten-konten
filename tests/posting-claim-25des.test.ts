import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { browserAccountId } from '../src/lib/browser-tiktok';
import { claimBrowserPost, enqueueDirectJob } from '../src/lib/tiktok-direct-queue';
import { seedWorkspaceRow } from './seed-workspace';

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');
const VIDEO = Buffer.from('00000020ftypisom' + 'x'.repeat(64));
const DRAFT = '11111111-1111-4111-8111-111111111111';
const ID = '22222222-2222-4222-8222-222222222222';
const account = browserAccountId('diana.livina');

test('posting terputus sesudah restart: verify read-only tidak diblokir cooldown mesin yang sama', t => {
  const dir = mkdtempSync(join(tmpdir(), 'asko-posting-claim-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  Object.assign(process.env, { ASKO_PRIVATE_ORIGIN: 'https://asko.example', ASKO_DB_PATH: join(dir, 'test.sqlite'),
    ASKO_STORAGE_KEY: '0'.repeat(64), ASKO_PRIVATE_PASSWORD: 'test-password' });
  seedWorkspaceRow([DRAFT]);
  const now = Date.parse('2026-12-25T02:57:00Z'); // 09.57 WIB, jadwal coba panel
  enqueueDirectJob(ID, account, 'mukena', now + 2.5 * 3600_000, 15, VIDEO, DRAFT);
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  // Lease kedaluwarsa karena connector restart/update: review +
  // browser_post_interrupted, next_check tiba, cooldown mesin 10 menit.
  db.prepare(`UPDATE direct_job SET state='review', next_check=?, verify_attempts=0,
    cooldown_machine='VM-18-187-ubuntu', cooldown_until=? WHERE id=?`)
    .run(now, now + 8 * 60_000, ID);
  db.prepare("INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)")
    .run(ID, 'browser_post_interrupted', null);
  db.close();
  const claimed = claimBrowserPost([account], now,
    { verify: true, connectorRelease: 2026122502, machine: 'VM-18-187-ubuntu' });
  assert.ok(claimed && 'verify' in claimed && claimed.verify,
    'verify anti-dobel harus terambil pada waktu coba yang ditampilkan panel');
  assert.equal(claimed.id, ID);
});

test('connector: username TikTok dikenal tidak hilang oleh bacaan tak meyakinkan, akun posting dicari ulang cepat', () => {
  const connector = read('connector/connector.mjs');
  const worker = read('connector/connector-worker.mjs');
  assert.match(connector, /read\.loggedIn !== false \? before : undefined/,
    'bacaan loggedIn=null mempertahankan username terakhir; hanya sign-out eksplisit yang menghapus');
  assert.match(connector, /ensurePostAccounts/,
    'connector menyediakan pencarian ulang akun TikTok saat belum ada jendela posting');
  assert.match(worker, /ensurePostAccounts/,
    'worker memicu pencarian ulang, bukan diam sampai cek per jam berikutnya');
  assert.equal(read('connector/VERSION').trim(), '2026122502');
});
