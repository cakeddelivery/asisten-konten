import assert from 'node:assert/strict';
import test from 'node:test';
import { capabilitySummary, machineFreshnessText, machineRetired, pcStateOf, proofText, queueLabel } from '../src/components/pc-status';
import { draftStatusLabel } from '../src/components/workspace';
import { crewOf } from '../src/lib/virtual-office';
import { productionBlockers } from '../src/lib/production-health';
import { creditsOf } from '../src/lib/production-health-server';

const now = Date.parse('2026-12-18T03:30:00.000Z');
const worker = { running: true, configured: true, renderer: true, busy: false, lastError: null };
const readyProfile = { id: 'pc-1', status: 'READY', fresh: true, account: 'a@example.com', credits: 30,
  accounts: [{ account: 'a@example.com', credits: 30, creditsReadAt: new Date(now - 60_000).toISOString(), scanState: 'ready' }] };

test('urgent blocker never sits under a green chip, even with a ready profile', () => {
  const status = { worker, profiles: [readyProfile],
    health: [{ key: 'maintenance-failed:VM-18:flow', level: 'urgent' as const, title: 'Flow VPS belum beres', body: 'x', href: '/x', action: 'Lihat', push: true, scope: 'shared' as const }] };
  assert.equal(pcStateOf(status as never), 'warn');
  const caps = capabilitySummary(status as never);
  assert.equal(caps.find(c => c.key === 'health')?.tone, 'bad');
});

test('capability summary separates connector, Flow, credit, TikTok schedule', () => {
  const status = { worker, profiles: [{ id: 'vps-1', status: 'READY', fresh: true, account: 'b@example.com', credits: null,
      accounts: [{ account: 'b@example.com', credits: null, scanState: 'credits_unreadable' }] }],
    machines: [{ machine: 'VM-18-187-ubuntu', profiles: 1, renderer: true, busy: false, fresh: true }],
    queue: [{ draftId: 'd1', scheduledAt: new Date(now + 3600_000).toISOString(), state: 'ready' as const, reason: 'schedule_unavailable' }] };
  const caps = Object.fromEntries(capabilitySummary(status as never).map(c => [c.key, c]));
  assert.equal(caps.connector.tone, 'ok');
  assert.equal(caps.flow.tone, 'bad');
  assert.equal(caps.credit.tone, 'bad');
  assert.equal(caps.schedule.tone, 'warn');
});

test('stale machines are human-aged and retired after a week', () => {
  const old = { fresh: false, reportedAt: now - 13 * 86_400_000 };
  assert.equal(machineRetired(old, now), true);
  assert.match(machineFreshnessText(old, now), /mesin lama.*13 hari lalu/);
  assert.doesNotMatch(machineFreshnessText(old, now), /detik/);
});

test('past draft is never labelled Terjadwal', () => {
  const past = { scheduledAt: new Date(now - 5 * 86_400_000).toISOString() };
  assert.equal(draftStatusLabel(past, undefined, now).status, 'Jadwal lewat');
  assert.equal(draftStatusLabel(past, { draftId: 'x', scheduledAt: past.scheduledAt, state: 'posted', reason: null }, now).status, 'Sudah tayang');
  const future = { scheduledAt: new Date(now + 3600_000).toISOString() };
  assert.equal(draftStatusLabel(future, { draftId: 'x', scheduledAt: future.scheduledAt, state: 'ready', reason: 'tiktok_scheduled' }, now).status, 'Terjadwal di TikTok');
  assert.equal(draftStatusLabel(future, undefined, now).status, 'Menunggu tayang');
});

test('CCTV blockers with profile suffix reach their division; loading claims nothing', () => {
  const crew = crewOf({ health: [
    { key: 'render-failed:diana:@diana.livina', level: 'urgent', title: 'Render gagal', body: 'x', href: '/x', action: 'Lihat', push: true, scope: 'profile' },
    { key: 'signed-out:tiktok:diana.livina', level: 'urgent', title: 'TikTok keluar', body: 'x', href: '/x', action: 'Login', push: true, scope: 'profile' },
  ] }, now);
  assert.equal(crew.find(c => c.id === 'dewi')?.state, 'error');
  assert.equal(crew.find(c => c.id === 'laras')?.state, 'error');
  assert.ok(crewOf(undefined, now).every(c => c.bubble === 'Memeriksa status…'));
});

test('credit on paper but render blocked is reconciled, stale credit not counted', () => {
  const blockers = productionBlockers({ now, lastReportAt: now, credits: [30],
    queue: [{ draftId: 'd1', scheduledAt: new Date(now + 3600_000).toISOString(), state: 'failed', reason: 'no_profile', title: 'Gamis', profileName: 'Diana', account: '@diana.livina' }] });
  assert.ok(blockers.some(b => b.key.startsWith('flow-credit-unusable:')), JSON.stringify(blockers.map(b => b.key)));
  const stale = creditsOf({ profiles: [{ fresh: true, account: 'a@example.com',
    accounts: [{ credits: 30, creditsReadAt: new Date(now - 3600_000).toISOString(), scanState: 'ready' }] }] } as never, now);
  assert.deepEqual(stale, [null], 'stale 30 kredit is not known credit');
  const fresh = creditsOf({ profiles: [{ fresh: true, account: 'a@example.com',
    accounts: [{ credits: 30, creditsReadAt: new Date(now - 60_000).toISOString(), scanState: 'ready' }] }] } as never, now);
  assert.deepEqual(fresh, [30]);
});

test('posting proof shows AI label, content checks, TikTok hand-over', () => {
  const item = { draftId: 'd1', scheduledAt: new Date(now + 3600_000).toISOString(), state: 'ready' as const, reason: 'tiktok_scheduled',
    proof: { aiLabelAt: now, contentCheckAt: now, handedAt: now } };
  assert.match(proofText(item), /label AI aktif.*pengecekan konten aktif.*diserahkan ke jadwal TikTok/);
  assert.match(queueLabel(item, 'ok')!.text, /Terjadwal di TikTok.*label AI aktif/);
});
