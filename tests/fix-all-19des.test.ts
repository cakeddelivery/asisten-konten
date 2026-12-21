import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { signInWithGoogle } from '../src/lib/accounts';
import { affiliateStatus, bindReferral, ensureAffiliateCode, markAffiliatePayoutPaid, recordAffiliateCommission, requestAffiliatePayout } from '../src/lib/affiliate';
import { completeImage } from '../src/lib/characters';
import { addMedia, mediaImage } from '../src/lib/media';
import { sceneQcLabel } from '../src/components/storyboard';
import { FOCUS_CAPTION, READ_CAPTION, SELECTORS, typeCaption } from '../connector/tiktok-poster.mjs';
import { seedWorkspaceRow } from './seed-workspace';

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');
function env(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'asko-fix-all-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  Object.assign(process.env, { ASKO_PRIVATE_ORIGIN: 'https://asko.example', ASKO_DB_PATH: join(dir, 'test.sqlite'),
    ASKO_STORAGE_KEY: '0'.repeat(64), ASKO_PRIVATE_PASSWORD: 'p'.repeat(40), ASIKO_AFFILIATE_RATE_BPS: '2000' });
  return dir;
}
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

test('affiliate nyata: kode idempotent, referral baru saja, komisi pembayaran pertama, tahan 7 hari, cair >=100rb', t => {
  env(t);
  const owner = signInWithGoogle({ sub: 'aff-1', email: 'owner.aff@example.com' }).account;
  const buyer = signInWithGoogle({ sub: 'aff-2', email: 'buyer.aff@example.com' }).account;
  const code = ensureAffiliateCode(owner.id);
  assert.match(code, /^ASKO[A-F0-9]{8}$/);
  assert.equal(ensureAffiliateCode(owner.id), code, 'idempotent');
  assert.equal(bindReferral(owner.id, code), false, 'self-referral ditolak');
  assert.equal(bindReferral(buyer.id, 'ASKO00000000'), false, 'kode asing ditolak');
  assert.equal(bindReferral(buyer.id, code), true);
  assert.equal(bindReferral(buyer.id, code), false, 'tidak bisa diikat ulang');
  const now = Date.parse('2026-12-19T05:00:00Z');
  const commission = recordAffiliateCommission({ userId: buyer.id, plan: 'BUSINESS', amount: 1_000_000 }, now)!;
  assert.equal(commission.amount, 200_000, '20% dari pembayaran pertama');
  assert.equal(commission.availableAt, now + 7 * 24 * 3600_000);
  assert.equal(recordAffiliateCommission({ userId: buyer.id, plan: 'BUSINESS', amount: 1_000_000 }, now), undefined, 'pembayaran kedua tidak menghasilkan komisi');
  let status = affiliateStatus(owner.id, now);
  assert.equal(status.referrals, 1); assert.equal(status.pending, 200_000); assert.equal(status.available, 0);
  assert.equal(requestAffiliatePayout(owner.id, now).error, 'below_minimum', 'masih ditahan');
  status = affiliateStatus(owner.id, now + 8 * 24 * 3600_000);
  assert.equal(status.available, 200_000);
  const payout = requestAffiliatePayout(owner.id, now + 8 * 24 * 3600_000) as { id: string; amount: number };
  assert.equal(payout.amount, 200_000);
  assert.equal(requestAffiliatePayout(owner.id, now + 8 * 24 * 3600_000).error, 'below_minimum', 'tidak bisa diminta dua kali');
  assert.equal(markAffiliatePayoutPaid(payout.id, now + 9 * 24 * 3600_000)?.amount, 200_000);
  assert.equal(markAffiliatePayoutPaid(payout.id), undefined, 'lunas sekali saja');
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  const ledger = db.prepare("SELECT amount FROM ledger WHERE category='Komisi affiliate'").get() as { amount: number };
  assert.equal(ledger.amount, 200_000, 'tercatat di Laporan');
  db.close();
});

test('gambar terpotong ditolak; blob rusak terbaca sebagai unreadable, bukan 500/grey box', t => {
  env(t);
  assert.equal(completeImage(png), 'image/png');
  assert.equal(completeImage(png.subarray(0, png.length - 20)), undefined, 'PNG tanpa IEND');
  assert.equal(completeImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16])), undefined, 'JPEG tanpa EOI');
  const saved = addMedia('admin', { kind: 'background', profile: 'main', name: 'Kedai', look: 'Kedai kecil dinding bata lampu kuning hangat', image: png });
  assert.ok('id' in saved);
  const truncated = addMedia('admin', { kind: 'background', profile: 'main', image: png.subarray(0, 40) });
  assert.deepEqual(truncated, { error: 'image' });
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  db.prepare('UPDATE asiko_media SET image=? WHERE id=?').run(Buffer.from('rusak'), (saved as { id: string }).id);
  db.close();
  const picture = mediaImage('admin', (saved as { id: string }).id)!;
  assert.ok('unreadable' in picture, 'route menjawab 410 media_unreadable');
});

test('storyboard: label scene konsisten dengan gate/persetujuan pemilik', () => {
  const base = { state: 'ready', qc: 'fix', qcReason: 'storyboard_failed sesudah 3 percobaan', owner: 'none' };
  assert.match(sceneQcLabel(base, false), /digambar ulang otomatis/, 'gagal QC digambar ulang sistem, bukan menunggu pemilik');
  assert.match(sceneQcLabel({ ...base, owner: 'approved' }, true), /^Disetujui pemilik — render boleh jalan/);
  assert.match(sceneQcLabel(base, true), /^Tidak mengunci render/);
  assert.equal(sceneQcLabel({ ...base, qc: 'pass' }, true), 'QC lulus');
});

test('caption: fallback fokus ulang per baris sampai utuh (kasus 36/361)', async () => {
  const caption = 'Jas hujan syari ini adem banget dipakai harian\nBahannya jatuh, tidak nerawang, resletingnya halus\nKlik keranjang kuning buat checkout #jashujan #lamongan';
  let text = '';
  let focused = false;
  const page = {
    rand: () => 0.5,
    sleep: async () => {},
    async find(specs: unknown) { return specs === SELECTORS.caption ? { x: 1, y: 1, w: 10, h: 10 } : null; },
    async evaluate(expression: string) {
      if (expression === READ_CAPTION) return text;
      if (expression === FOCUS_CAPTION) { focused = true; return true; }
      return null;
    },
    async clickAt() { focused = false; }, // TikTok re-render steals focus after the click
    async selectAll() {},
    async press(name: string) { if (name === 'Backspace') text = ''; if (name === 'Enter' && focused) text += '\n'; },
    async insertText(value: string) { if (focused) text += value; focused = false; }, // focus lost after each line
    async typeChar(value: string) { if (focused) text += value; },
  };
  await typeCaption(page, caption);
  assert.ok(text.replace(/\s+/g, ' ').includes('Klik keranjang kuning'), `caption utuh, terbaca: ${text}`);
});

test('revive v28 + aset branding ada + rilis connector naik', t => {
  env(t);
  seedWorkspaceRow(['11111111-1111-4111-8111-111111111111']);
  assert.equal(read('connector/VERSION').trim(), '2026122102');
  assert.match(read('connector/brief-version.mjs'), /storyboard-window-21des-v37/);
  assert.match(read('src/lib/tiktok-direct-queue.ts'), /schedule_revive_v28/);
  const kit = read('src/components/branding-kit.tsx');
  for (const match of kit.matchAll(/image: '([^']+)'/g))
    assert.ok(existsSync(join(process.cwd(), 'public/branding', match[1])), `aset branding ${match[1]} ada`);
  assert.doesNotMatch(read('src/components/workspace.tsx'), /Kode latihan|Buat kode demo/);
});

test('ui watch: fingerprint change detection and safe popup labels', async () => {
  const watch = await import('../connector/ui-watch.mjs') as any;
  assert.equal(watch.UI_WATCH_EVERY_MS, 60_000);
  const before = ['button:post', 'button:schedule', 'e2e:upload'];
  assert.ok(watch.uiChange(before, [...before, 'dialog:']), 'dialog baru terdeteksi menit itu juga');
  const change = watch.uiChange(before, ['button:publish', 'button:plan', 'e2e:studio-upload']);
  assert.ok(change && change.added.length === 3 && change.removed.length === 3);
  assert.notEqual(watch.uiFingerprintHash(before), watch.uiFingerprintHash(['button:publish']));
  for (const safe of ['Got it', 'Mengerti', 'Not now', 'Lain kali', 'Skip', 'Close', 'Tutup', 'OK'])
    assert.equal(watch.safePopupLabel(safe), true, safe);
  for (const never of ['Post', 'Schedule', 'Delete', 'Discard', 'Allow', 'Turn on', 'Confirm', 'Continue', 'Pay now', 'Add product'])
    assert.equal(watch.safePopupLabel(never), false, never);
  const poster = read('connector/tiktok-poster.mjs');
  assert.match(poster, /POPUP_SWEEP/);
  assert.match(poster, /sweepPopups\(page, 1\)/, 'popup sweep while waiting for a step');
  const connector = read('connector/connector.mjs');
  assert.match(connector, /setInterval\(\(\) => \{ void uiWatchTick\(\); \}, UI_WATCH_EVERY_MS\)/);
  assert.match(connector, /isRendering\(\) \|\| isPosting\(\) \|\| isControlling\(\)/, 'watch never fights a job');
});

test('flow scan: RAM-aware rotating batch, paced, profile clicked for realtime credit', async () => {
  const schedule = await import('../connector/flow-scan-schedule.mjs') as any;
  assert.equal(schedule.scanBatchSize(4 * 1024 ** 3), 2, '4 GB VPS scans 2 rotating accounts per tick');
  assert.equal(schedule.scanBatchSize(16 * 1024 ** 3), 8);
  assert.equal(schedule.scanPaceMs(4 * 1024 ** 3), 3000);
  const accounts = [
    { authUser: 0, account: 'active@x.id', creditsReadAt: '2026-12-19T00:00:00Z' },
    { authUser: 1, account: 'fresh@x.id', creditsReadAt: '2026-12-19T05:00:00Z' },
    { authUser: 2, account: 'stale@x.id', creditsReadAt: '2026-12-19T01:00:00Z' },
    { authUser: 3, account: 'never@x.id' },
  ];
  assert.deepEqual(schedule.scanBatch(accounts, { batchSize: 2, activeAccount: 'active@x.id' }), [3, 2],
    'never-read then stalest, active excluded');
  const flow = read('connector/flow-accounts.mjs');
  assert.match(flow, /btn\.click\(\);\s*\n\s*await wait\(800\)/, 'profile clicked and settled before reading credit');
  assert.match(flow, /stable < 2/, 'credit read until stable (realtime, not first paint)');
  assert.match(flow, /keepUnvisited/, 'batch scan keeps unvisited account rows');
  const connector = read('connector/connector.mjs');
  assert.match(connector, /force \? true : 'batch'/, '5-minute tick is a batch, full scan only when forced');
  assert.match(connector, /allowProjectCreate: !batchAuthUsers/, 'batch never creates a project to read balance');
});
