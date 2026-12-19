import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { FEEDBACK_MAILTO, draftStatusLabel } from '../src/components/workspace';
import { storyboardApproveState } from '../src/components/storyboard';
import { screenControlling } from '../src/components/remote-screen';

const now = Date.parse('2026-12-19T02:00:00.000Z');
const at = (offsetMs: number) => new Date(now + offsetMs).toISOString();
const queue = (state: string, reason: string | null, extra: object = {}) =>
  ({ draftId: 'd1', scheduledAt: at(-3600_000), state, reason, ...extra }) as never;

test('Jadwal: slot lewat dapat badge overdue, statusnya tetap yang sebenarnya', () => {
  const past = { scheduledAt: at(-2 * 3600_000) };
  // Antre retry sesudah slot lewat: overdue + antre retry, bukan "Terjadwal".
  const retry = draftStatusLabel(past, queue('ready', 'schedule_retry'), now);
  assert.equal(retry.overdue, true);
  assert.equal(retry.status, 'Antre retry jadwal TikTok');
  // Gagal sesudah slot lewat.
  const failed = draftStatusLabel(past, queue('failed', 'no_profile', { retry: true }), now);
  assert.equal(failed.overdue, true);
  assert.match(failed.status, /Gagal dibuat/);
  assert.equal(draftStatusLabel(past, queue('post_failed', 'login'), now).status, 'Gagal posting');
  // Tanpa antrean sama sekali: jadwal lewat.
  assert.equal(draftStatusLabel(past, undefined, now).status, 'Jadwal lewat');
  assert.equal(draftStatusLabel(past, undefined, now).overdue, true);
});

test('Jadwal: terjadwal di TikTok dan sudah tayang tidak overdue', () => {
  const future = { scheduledAt: at(3600_000) };
  const onTikTok = draftStatusLabel(future, queue('ready', 'tiktok_scheduled'), now);
  assert.equal(onTikTok.status, 'Terjadwal di TikTok');
  assert.equal(onTikTok.overdue, false);
  // Jamnya sudah lewat tapi sudah diserahkan ke jadwal TikTok: bukan overdue Asiko.
  const handed = draftStatusLabel({ scheduledAt: at(-3600_000) }, queue('ready', 'tiktok_scheduled'), now);
  assert.equal(handed.status, 'Terjadwal di TikTok');
  assert.equal(handed.overdue, false);
  assert.equal(draftStatusLabel({ scheduledAt: at(-3600_000) }, queue('posted', null), now).overdue, false);
  // Slot mendatang yang masih antre render: status antre, belum overdue.
  const queued = draftStatusLabel(future, queue('queued', null), now);
  assert.equal(queued.status, 'Antre render');
  assert.equal(queued.overdue, false);
  assert.equal(draftStatusLabel(future, queue('queued', 'storyboard_qc_fix'), now).status, 'Menunggu storyboard/QC');
});

test('Storyboard: Setujui & render disabled + alasan saat render terkunci QC', () => {
  const qcFix = storyboardApproveState(
    { ok: false, code: 'storyboard_qc_fix', detail: 'Scene Hook gagal QC sistem berulang.' }, 'auto');
  assert.equal(qcFix.visible, true);
  assert.equal(qcFix.disabled, true);
  assert.match(qcFix.reason, /terkunci QC/);
  assert.match(qcFix.reason, /Regenerate/);
  const unverified = storyboardApproveState(
    { ok: false, code: 'storyboard_qc_unverified', detail: 'Scene Isi belum terverifikasi.' }, 'owner');
  assert.equal(unverified.disabled, true);
  assert.match(unverified.reason, /belum terverifikasi/);
  // Scene masih digambar (mode owner): disabled, alasan menunggu QC.
  const pending = storyboardApproveState(
    { ok: false, code: 'storyboard_pending', detail: 'Scene Hook sedang digambar.' }, 'owner');
  assert.equal(pending.visible, true);
  assert.equal(pending.disabled, true);
  assert.match(pending.reason, /lulus QC/);
  // Mode auto saat sistem masih bekerja: tombol disembunyikan, bukan disabled membingungkan.
  assert.equal(storyboardApproveState(
    { ok: false, code: 'storyboard_pending', detail: 'x' }, 'auto').visible, false);
  // Satu-satunya keadaan tombol aktif: QC lulus, menunggu persetujuan pemilik.
  const ownerPending = storyboardApproveState(
    { ok: false, code: 'storyboard_owner_pending', detail: 'x' }, 'owner');
  assert.deepEqual(ownerPending, { visible: true, disabled: false, reason: '' });
  assert.equal(storyboardApproveState({ ok: true }, 'owner').visible, false);
});

test('Layar connector: banner hilang sesudah Selesai walau frame lama masih controlling', () => {
  assert.equal(screenControlling(true, true, false), true);
  assert.equal(screenControlling(false, true, false), true);
  // Selesai ditekan, jendela dikembalikan, frame berikutnya belum datang.
  assert.equal(screenControlling(false, true, true), false);
  assert.equal(screenControlling(true, true, true), false);
  assert.equal(screenControlling(false, false, false), false);
  const source = readFileSync(new URL('../src/components/remote-screen.tsx', import.meta.url), 'utf8');
  assert.match(source, /input\.type === 'release'\) \{ setHeld\(false\); setReleased\(true\)/);
  assert.match(source, /const controlling = screenControlling\(held, frame\?\.controlling, released\)/);
});

test('Feedback: tombol masukan mailto mudah ditemukan (sidebar + Lainnya)', () => {
  assert.match(FEEDBACK_MAILTO, /^mailto:[^?]+@[^?]+\?subject=/);
  assert.match(decodeURIComponent(FEEDBACK_MAILTO), /Masukan untuk Asiko/);
  const source = readFileSync(new URL('../src/components/workspace.tsx', import.meta.url), 'utf8');
  // Desktop: sidebar foot; HP: menu Lainnya.
  assert.equal(source.match(/href=\{FEEDBACK_MAILTO\}/g)?.length, 2);
  assert.match(source, /Kirim masukan/);
});

test('Jadwal page renders per-item badges in agenda and calendar', () => {
  const source = readFileSync(new URL('../src/components/workspace.tsx', import.meta.url), 'utf8');
  assert.match(source, /<Agenda items=\{agendaItems\} queue=\{queueOf\}/);
  assert.match(source, /<ContentCalendar items=\{scheduled\} queue=\{queueOf\}/);
  assert.match(source, /schedule-badge" data-tone="bad">Lewat jadwal/);
  assert.match(source, /calendar-badge/);
});
