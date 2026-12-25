import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { browserAccountId } from '../src/lib/browser-tiktok';
import { claimBrowserPost, enqueueDirectJob } from '../src/lib/tiktok-direct-queue';
import { azkaStatusView } from '../src/lib/azka-status-view';
import { seedWorkspaceRow } from './seed-workspace';

import { createMaintenance } from '../connector/maintenance.mjs';

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');
const VIDEO = Buffer.from('00000020ftypisom' + 'x'.repeat(64));
const account = browserAccountId('diana.livina');
const MUKENA = '22222222-2222-4222-8222-222222222222';
const FUTURE = '33333333-3333-4333-8333-333333333333';
const DRAFT_A = '11111111-1111-4111-8111-111111111111';
const DRAFT_B = '44444444-4444-4444-8444-444444444444';

test('health gagal produk tidak memblokir claim: job tertahan tertua (verify Mukena) menang atas hand-over masa depan', t => {
  const dir = mkdtempSync(join(tmpdir(), 'asko-health-gate-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  Object.assign(process.env, { ASKO_PRIVATE_ORIGIN: 'https://asko.example', ASKO_DB_PATH: join(dir, 'test.sqlite'),
    ASKO_STORAGE_KEY: '0'.repeat(64), ASKO_PRIVATE_PASSWORD: 'test-password' });
  seedWorkspaceRow([DRAFT_A, DRAFT_B]);
  const now = Date.parse('2026-12-25T03:53:00Z'); // 10.53 WIB panel diperiksa ulang
  // Mukena slot 12.30 hari ini: posting terputus, verify 0/6, waktunya tiba.
  enqueueDirectJob(MUKENA, account, 'mukena', now + 97 * 60_000, 15, VIDEO, DRAFT_A);
  // Hand-over masa depan (besok) yang selalu dipilih claim lebih dulu.
  enqueueDirectJob(FUTURE, account, 'sepatu', now + 20 * 3600_000, 15, VIDEO, DRAFT_B);
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  db.prepare(`UPDATE direct_job SET state='review', next_check=?, verify_attempts=0 WHERE id=?`).run(now, MUKENA);
  db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(MUKENA, 'browser_post_interrupted', null);
  db.prepare(`UPDATE direct_job SET state='scheduled', next_check=0 WHERE id=?`).run(FUTURE);
  db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)')
    .run(FUTURE, 'ui_changed_product_search', 'tahap product_search: tampilan terlihat — tombol: Berikutnya');
  db.close();
  const claimed = claimBrowserPost([account], now,
    { verify: true, connectorRelease: 2026122504, machine: 'VM-18-187-ubuntu' });
  assert.ok(claimed, 'claim tidak boleh kosong selama job tertahan menunggu');
  assert.equal(claimed.id, MUKENA,
    'job tertahan tertua terambil, bukan hand-over masa depan terus-menerus');
  assert.ok('verify' in claimed && claimed.verify, 'verify anti-dobel dulu sebelum repost');
});

test('snapshot diagnosis tampil walau ada antrean schedule_date', () => {
  const detail = 'tahap product_search: tampilan terlihat — judul: Etalase; tombol: Berikutnya, Batal; kolom: kolom "Ketik di sini"';
  const view = azkaStatusView({
    azka: { enabled: true, healthy: true, detail: '', todayScenes: 1, updatedAt: Date.now() },
    machines: [{ machine: 'VM-18-187-ubuntu', fresh: true, busy: true }],
    queue: [
      { scheduledAt: new Date(Date.now() + 3600_000).toISOString(), state: 'ready',
        reason: 'schedule_retry', title: 'Sepatu' } as any,
      { scheduledAt: new Date(Date.now() + 7200_000).toISOString(), state: 'ready',
        reason: 'ui_changed_product_search', detail, title: 'Mukena' } as any,
    ],
  });
  assert.match(view.waitingLine ?? '', /tampilan terlihat/,
    'snapshot tidak kalah prioritas dari label schedule_date');
  assert.match(view.waitingLine ?? '', /Ketik di sini/);
});

test('catatan maintenance tidak memotong snapshot di ujung note', () => {
  const maintenance = createMaintenance({ checks: [] });
  const note = 'TikTok mengubah tampilan kolom cari produk dan Asiko belum bisa menemukannya, jadi posting berhenti '
    + 'di langkah ini. Video ditahan (tidak diposting tanpa keranjang kuning/label AI) dan dicoba lagi terbatas; '
    + 'retry yang sama tidak memperbaiki tampilan baru, jadi bila tetap gagal connector perlu diperbarui '
    + '(laporkan ke pengembang Asiko). Bukti tampilan yang tercatat: tahap product_search: tampilan terlihat — '
    + 'judul: Etalase; tombol: Berikutnya, Batal; kolom: kolom "Ketik di sini"';
  maintenance.note({ id: 'tiktok:product_search', label: 'Tampilan TikTok Studio', state: 'failed', note });
  const event = maintenance.report()!.events.at(-1)!;
  assert.match(event.note, /tampilan terlihat/, 'snapshot utuh di panel merah');
  assert.match(event.note, /Ketik di sini/);
});

test('rilis connector naik', () => {
  assert.equal(read('connector/VERSION').trim(), '2026122504');
});
