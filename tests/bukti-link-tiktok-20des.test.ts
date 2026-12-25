import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { browserAccountId } from '../src/lib/browser-tiktok';
import { claimBrowserPost, enqueueDirectJob, finishBrowserPost, finishBrowserVerify, listDirectJobs, postProofComplete, recordPostExpectation } from '../src/lib/tiktok-direct-queue';
import { seedWorkspaceRow } from './seed-workspace';
import { matchingVideoHref, proofFromOpened, proofComplete } from '../connector/tiktok-poster.mjs';

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');
const VIDEO = Buffer.from('00000020ftypisom' + 'x'.repeat(64));
const DRAFT = '11111111-1111-4111-8111-111111111111';
const id = (n: number) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
function env(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'asko-bukti-link-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  Object.assign(process.env, { ASKO_PRIVATE_ORIGIN: 'https://asko.example', ASKO_DB_PATH: join(dir, 'test.sqlite'),
    ASKO_STORAGE_KEY: '0'.repeat(64), ASKO_PRIVATE_PASSWORD: 'test-password' });
  seedWorkspaceRow([DRAFT]);
}
const account = browserAccountId('diana.livina');
const caption = 'Mukena Safwah Rayon Premium adem banget buat tarawih';
const proof = { url: 'https://www.tiktok.com/@diana.livina/video/1234567890', accountVerified: true,
  captionVerified: true, productVerified: true, aiLabelVerified: true };

test('link dipilih dari baris caption cocok, bukan link pertama', () => {
  const rows = [
    { href: 'https://www.tiktok.com/@diana.livina/video/111', text: 'video lama lain' },
    { href: 'https://www.tiktok.com/@diana.livina/video/222?x=1', text: caption + ' #mukena' },
  ];
  assert.equal(matchingVideoHref(rows, caption, 'diana.livina'), 'https://www.tiktok.com/@diana.livina/video/222');
  assert.equal(matchingVideoHref(rows, caption, 'akun.lain'), undefined);
});

test('proof dari video dibuka: akun/caption/produk/label AI wajib cocok', () => {
  const opened = proofFromOpened({ url: proof.url, username: 'diana.livina', caption,
    product: { id: '1730', name: 'Mukena Safwah Rayon Premium' },
    text: caption + ' keranjang kuning Mukena Safwah Rayon Premium AI-generated content', hrefs: [] });
  assert.equal(proofComplete(opened), true);
  const wrong = proofFromOpened({ url: 'https://www.tiktok.com/@orang.lain/video/9', username: 'diana.livina',
    caption, product: { name: 'Mukena Safwah' }, text: caption, hrefs: [] });
  assert.equal(proofComplete(wrong), false);
  assert.equal(postProofComplete(proof, { username: 'diana.livina', productName: 'Mukena' }), true);
  assert.equal(postProofComplete({ ...proof, productVerified: false }, { username: 'diana.livina', productName: 'Mukena' }), false);
  assert.equal(postProofComplete({ ...proof, url: proof.url + '?token=abc' }, { username: 'diana.livina' }), true);
});

test('ok tanpa bukti link = proof_pending, bukan PUBLISH_COMPLETE; dengan bukti = selesai', t => {
  env(t);
  const now = Date.parse('2026-12-20T05:00:00Z');
  enqueueDirectJob(id(1), account, caption, now - 60_000, 10, VIDEO, DRAFT);
  const claimed = claimBrowserPost([account], now, { verify: true, connectorRelease: 2026122102 }) as unknown as { id: string; leaseToken: string };
  recordPostExpectation(id(1), { username: 'diana.livina', productName: 'Mukena Safwah Rayon Premium' });
  assert.equal(finishBrowserPost(id(1), { ok: true, aiLabel: true, contentCheck: true }, now, claimed.leaseToken), true);
  let row = (listDirectJobs() as unknown as { id: string; state: string }[]).find(r => r.id === id(1));
  assert.equal(row?.state, 'proof_pending');
  // Resolver claims it (proofOnly) and completes only with opened proof.
  const verify = claimBrowserPost([account], now + 3 * 60_000, { verify: true, connectorRelease: 2026122102 }) as unknown as
    { id: string; leaseToken: string; verify?: boolean; proofOnly?: boolean };
  assert.equal(verify?.verify, true); assert.equal(verify?.proofOnly, true);
  assert.equal(finishBrowserVerify(id(1), 'found_posted', proof.url, now + 4 * 60_000, verify.leaseToken, proof), true);
  row = (listDirectJobs() as unknown as { id: string; state: string }[]).find(r => r.id === id(1));
  assert.equal(row?.state, 'PUBLISH_COMPLETE');
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  const stored = db.prepare('SELECT tiktok_url, proof_at FROM direct_job WHERE id=?').get(id(1)) as { tiktok_url: string; proof_at: number };
  db.close();
  assert.equal(stored.tiktok_url, proof.url); assert.ok(stored.proof_at);
});

test('proof absent tidak pernah repost; scheduled lewat jam bukan posted', t => {
  env(t);
  const now = Date.parse('2026-12-20T05:00:00Z');
  enqueueDirectJob(id(2), account, caption, now - 3600_000, 10, VIDEO, DRAFT);
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  db.prepare("UPDATE direct_job SET state='TIKTOK_SCHEDULED', publish_id='tiktok-schedule', ai_label_at=?, content_check_at=? WHERE id=?")
    .run(now - 7200_000, now - 7200_000, id(2));
  db.close();
  const claimed = claimBrowserPost([account], now, { verify: true, connectorRelease: 2026122102 }) as unknown as
    { id: string; leaseToken: string; verify?: boolean; proofOnly?: boolean };
  assert.equal(claimed?.verify, true, 'scheduled lewat jam diklaim sebagai proof, bukan posted');
  assert.equal(finishBrowserVerify(id(2), 'absent', undefined, now, claimed.leaseToken), true);
  const row = (listDirectJobs() as unknown as { id: string; state: string }[]).find(r => r.id === id(2));
  assert.equal(row?.state, 'proof_pending', 'absent pada proof-only tidak requeue posting');
});

test('Mukena storyboard bergerak: cooldown 5 menit, prioritas jam tayang, gate terpisah', () => {
  const store = read('src/lib/storyboard-store.ts');
  assert.match(store, /5 \* 60_000/);
  assert.match(store, /ORDER BY COALESCE\(due_at/);
  assert.match(read('connector/connector-worker.mjs'), /canStoryboard/);
  assert.match(read('connector/connector.mjs'), /const canStoryboard/);
  assert.match(store, /sweepBlockingStoryboards/);
  assert.match(read('src/instrumentation.ts'), /sweepBlockingStoryboards/);
  assert.match(read('connector/connector-worker.mjs'), /product_reference_unavailable/);
});

test('saldo aktif VPS: akun aktif dipulihkan sesudah batch, retry 3 menit', () => {
  const connector = read('connector/connector.mjs');
  assert.match(connector, /activeAccountBeforeScan/);
  assert.doesNotMatch(connector, /profile\.account = profile\.accounts\[0\]\.account/);
  assert.match(connector, /PILOT_UNREADABLE_RETRY_MS = 3 \* 60_000/);
});

test('Desktop auto-update supervisor Windows aman', () => {
  const connector = read('connector/connector.mjs');
  assert.match(connector, /ASKO_WINDOWS_SUPERVISED/);
  assert.match(connector, /windowsSupervised \? 75 : 0/);
  const ps1 = read('connector/tools/start-connector.ps1');
  assert.match(ps1, /-Supervise/);
  assert.match(ps1, /\$code -eq 75/);
  assert.doesNotMatch(ps1, /Get-Cookie|document.cookie/i);
});

test('UI bukti link klikabel dan warn tanpa proof', () => {
  const pc = read('src/components/pc-status.tsx');
  assert.match(pc, /Buka video/);
  assert.match(pc, /Bukti link TikTok belum terverifikasi/);
  assert.match(read('src/components/workspace.tsx'), /ProofLink/);
  assert.equal(read('connector/VERSION').trim(), '2026122502');
});
