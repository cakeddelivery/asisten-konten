import assert from 'node:assert/strict';
import test from 'node:test';
import { productionBlockers, type HealthInput } from '../src/lib/production-health';
import { blockerNotices, noticesFor } from '../src/lib/notifier';
import { pruneOldDrafts, PRUNE_TO } from '../src/lib/autopilot';
import type { WorkspaceData } from '../src/lib/workspace-data';

const NOW = Date.parse('2026-12-05T10:00:00Z');
const at = (hours: number) => new Date(NOW + hours * 3600_000).toISOString();
const base = (over: Partial<HealthInput> = {}): HealthInput => ({ now: NOW, queue: [], lastReportAt: NOW - 60_000, credits: [120],
  scheduler: { lastRun: NOW - 5_000, error: null }, autopilotProblems: {}, drafts: { count: 10, cap: 400 }, shop: [], cartGaps: [], ...over });
const keys = (input: HealthInput) => productionBlockers(input).map(item => item.key);

test('a healthy pipeline raises nothing', () => {
  assert.deepEqual(keys(base({ queue: [{ draftId: 'a', scheduledAt: at(3), state: 'queued', reason: null, title: 'Kopi' }] })), []);
});

test('a PC that is off before a due video is urgent, but not when nothing is due', () => {
  const queue = [{ draftId: 'a', scheduledAt: at(3), state: 'queued', reason: null, title: 'Kopi susu' }];
  const off = productionBlockers(base({ queue, lastReportAt: NOW - 30 * 60_000 }));
  assert.equal(off[0].key, 'pc-offline:profile');
  assert.equal(off[0].level, 'urgent');
  assert.match(off[0].body, /Kopi susu/);
  assert.equal(off[0].push, false, 'the notifier already pushes this one');
  assert.deepEqual(keys(base({ queue: [{ ...queue[0], scheduledAt: at(10) }], lastReportAt: null })), [], 'due later than 6 hours: no alarm yet');
});

test('no Flow account or no credit stops renders of the next day', () => {
  const queue = [{ draftId: 'a', scheduledAt: at(5), state: 'queued', reason: null }];
  assert.deepEqual(keys(base({ queue, credits: [0, 0] })), ['flow-no-credit:profile']);
  assert.deepEqual(keys(base({ queue, credits: [] })), ['flow-no-account:profile']);
  assert.deepEqual(keys(base({ queue, credits: [0, null] })), [], 'a balance not read yet is not called empty');
  assert.deepEqual(keys(base({ queue, credits: [0, 30] })), [], 'one account with credit is enough');
  assert.deepEqual(keys(base({ queue: [], credits: [0] })), [], 'nothing waiting for a render');
});

test('a scheduler that stopped is urgent', () => {
  assert.deepEqual(keys(base({ scheduler: { lastRun: NOW - 10 * 60_000, error: null } })), ['scheduler-stopped']);
  assert.deepEqual(keys(base({ scheduler: { lastRun: NOW, error: 'workspace_unreadable' } })), ['scheduler-unreadable']);
});

test('stopped, stuck, late and never-made videos are told, urgent first', () => {
  const list = productionBlockers(base({ queue: [
    { draftId: 'h', scheduledAt: at(-30), state: 'post_failed', reason: 'qc_failed', title: 'Ditahan' },
    { draftId: 'p', scheduledAt: at(-1), state: 'post_failed', reason: 'captcha', autoRetry: { kind: 'verify', attempt: 6, budget: 6, owner: true }, title: 'Captcha' },
    { draftId: 's', scheduledAt: at(-2), state: 'posting', reason: null, title: 'Lama' },
    { draftId: 'r', scheduledAt: at(-1), state: 'ready', reason: null, title: 'Siap' },
    { draftId: 'f', scheduledAt: at(-1), state: 'failed', reason: 'flow_render_failed', retry: true, title: 'Gagal' },
    { draftId: 'n', scheduledAt: at(4), state: 'not_queued', reason: 'tiktok_disconnected', title: 'Putus' },
    { draftId: 'o', scheduledAt: at(4), state: 'not_queued', reason: 'production_off', title: 'Mati' },
  ] }));
  assert.deepEqual(list.map(item => item.key), ['render-failed:profile', 'post-stopped:profile', 'posting-stuck:profile', 'ready-late:profile', 'not-queued:tiktok_disconnected:profile', 'not-queued:production_off:profile', 'held:profile']);
  assert.ok(list.slice(0, 6).every(item => item.level === 'urgent'));
  assert.equal(list.at(-1)!.level, 'warn', 'a held video is a reminder, not an alarm');
  assert.equal(list.find(item => item.key === 'not-queued:tiktok_disconnected:profile')!.href, '/dashboard/settings#tiktok');
});

test('a video held because its yellow cart cannot be attached is urgent, and not counted as a stopped post', () => {
  const list = productionBlockers(base({ queue: [
    { draftId: 'c', scheduledAt: at(-1), state: 'post_failed', reason: 'cart_unavailable', title: 'Mukena' },
  ] }));
  assert.deepEqual(list.map(item => item.key), ['cart-held:profile']);
  assert.equal(list[0].level, 'urgent');
  assert.equal(list[0].href, '/dashboard/catalog');
  assert.match(list[0].body, /Mukena.*ID produk/);
});

test('Autopilot, quota and the yellow cart', () => {
  assert.deepEqual(keys(base({ autopilotProblems: { acc: 'quota_full' }, drafts: { count: 400, cap: 400 } })), ['autopilot:quota_full:acc'], 'one alarm for a full quota');
  const mismatch = productionBlockers(base({ autopilotProblems: { opaque: 'no_business_profile' }, autopilotDiagnostics: { opaque: { code: 'no_business_profile', account: '@diana.livina', profiles: ['Diana (@versho_7)'], detail: 'Produksi Autopilot @diana.livina tidak cocok; profil terhubung: Diana (@versho_7).' } } }));
  assert.equal(mismatch[0].href, '/dashboard/settings#profil');
  assert.match(mismatch[0].body, /@diana\.livina.*Diana \(@versho_7\)/);
  assert.doesNotMatch(mismatch[0].body, /opaque/);
  assert.deepEqual(keys(base({ drafts: { count: 395, cap: 400 } })), ['drafts-full']);
  const shop = productionBlockers(base({ shop: [{ username: 'toko', refreshUntil: NOW + 2 * 86_400_000 }, { username: 'lain', refreshUntil: NOW + 20 * 86_400_000 }], cartGaps: ['Sepatu'] }));
  assert.deepEqual(shop.map(item => [item.key, item.level]), [['shop-expiry:toko', 'urgent'], ['cart-gap:profile', 'warn']]);
  assert.match(shop[0].title, /@toko segera habis/);
  const none = productionBlockers(base({ cartless: ['Tips merawat mukena'] }));
  assert.deepEqual(none.map(item => [item.key, item.level]), [['cart-none:profile', 'warn']], 'a brief without a product on a yellow-cart account');
  assert.match(none[0].body, /Tips merawat mukena.*tanpa keranjang kuning/);
});

test('push: every urgent blocker the queue notices do not cover, reminded every 3 hours', () => {
  const blockers = productionBlockers(base({ credits: [0], queue: [
    { draftId: 'q', scheduledAt: at(2), state: 'queued', reason: null },
    { draftId: 'p', scheduledAt: at(-1), state: 'post_failed', reason: 'captcha', autoRetry: { kind: 'verify', attempt: 6, budget: 6, owner: true } },
  ] }));
  const pushed = blockerNotices(blockers);
  assert.deepEqual(pushed.map(item => item.key), ['health:flow-no-credit:profile'], 'the stopped post is pushed by noticesFor already');
  assert.equal(pushed[0].url, '/dashboard/settings#flow');
  assert.ok(pushed[0].every! > 0);
  assert.deepEqual(noticesFor([{ draftId: 'p', scheduledAt: at(-1), state: 'post_failed', reason: 'captcha', autoRetry: { kind: 'verify', attempt: 6, budget: 6, owner: true } }], undefined, NOW).map(item => item.key), ['post:p:captcha']);
});

test('old posted drafts are cleared only when the quota is nearly full', () => {
  const draft = (id: string, hours: number) => ({ id, scheduledAt: at(hours), brief: { title: id } }) as unknown as WorkspaceData['drafts'][number];
  const many = (count: number) => ({ drafts: Array.from({ length: count }, (_, index) => draft('d' + index, -24 * (400 - index))) }) as WorkspaceData;
  const roomy = many(300);
  assert.equal(pruneOldDrafts(roomy, NOW), 0, 'plenty of room: history is kept');
  const full = many(390);
  full.drafts.push(draft('future', 5));
  const removed = pruneOldDrafts(full, NOW, new Set(['d0']));
  assert.equal(full.drafts.length, PRUNE_TO);
  assert.equal(removed, 91);
  assert.ok(full.drafts.some(item => item.id === 'd0'), 'a held or rendering video stays');
  assert.ok(full.drafts.some(item => item.id === 'future'), 'upcoming videos stay');
  assert.ok(!full.drafts.some(item => item.id === 'd1'), 'the oldest go first');
});

test('an account signed out of a connector window is told to the owner, with where to sign in again', async () => {
  const out = productionBlockers(base({ signedOut: [
    { kind: 'tiktok', account: 'diana.shop', machine: 'VM-18-187-ubuntu', since: new Date(NOW - 3600_000).toISOString() },
    { kind: 'flow', account: 'asko.noltiga@gmail.com', machine: 'PC' },
  ] }));
  const tiktok = out.find(item => item.key === 'signed-out:tiktok:diana.shop')!;
  assert.equal(tiktok.level, 'urgent');
  assert.match(tiktok.title, /@diana\.shop keluar/);
  assert.equal(tiktok.href, '/dashboard/layar?for=tiktok&machine=VM-18-187-ubuntu');
  const flow = out.find(item => item.key === 'signed-out:flow:asko.noltiga@gmail.com')!;
  assert.equal(flow.level, 'warn', 'other accounts may still render');
  // Both reach the phone: the TikTok one as urgent, the Flow one as a warning that notifies.
  assert.deepEqual(blockerNotices(out).map(item => item.key).filter(key => key.includes('signed-out')).sort(),
    ['health:signed-out:flow:asko.noltiga@gmail.com', 'health:signed-out:tiktok:diana.shop']);
});

test('a signed-out account still signed in elsewhere, or out for days, is not reported', async () => {
  const { signedOutOf } = await import('../src/lib/production-health-server');
  const now = Date.parse('2026-12-06T02:00:00Z');
  const status = { profiles: [{ account: 'b@gmail.com', accounts: [{ account: 'c@gmail.com' }] }], signedOut: [
    { kind: 'tiktok', account: 'diana.shop', machine: 'PC' }, { kind: 'tiktok', account: 'lain', machine: 'PC' },
    { kind: 'flow', account: 'c@gmail.com' }, { kind: 'flow', account: 'a@gmail.com', since: new Date(now - 4 * 86_400_000).toISOString() },
    { kind: 'flow', account: 'd@gmail.com', since: new Date(now - 3600_000).toISOString() }, { kind: 'other', account: 'x' },
  ] };
  const result = signedOutOf(status as never, now, username => username === 'diana.shop');
  assert.deepEqual(result.map(item => item.kind + ':' + item.account), ['tiktok:lain', 'flow:d@gmail.com']);
});


test('warnings are grouped and labelled per business profile, never as one global production problem', () => {
  const list = productionBlockers(base({ queue: [
    { draftId: 'd1', scheduledAt: at(-1), state: 'failed', reason: 'flow_render_failed', retry: true, title: 'Mukena', profileId: 'diana', profileName: 'Diana', account: '@diana.livina' },
    { draftId: 'a1', scheduledAt: at(-1), state: 'post_failed', reason: 'captcha', autoRetry: { kind: 'verify', attempt: 6, budget: 6, owner: true }, title: 'Poster ASIKO', profileId: 'asiko', profileName: 'ASIKO', account: '@lamonganasi' },
    { draftId: 'd2', scheduledAt: at(-1), state: 'post_failed', reason: 'caption_not_set', title: 'Gamis', profileId: 'diana', profileName: 'Diana', account: '@diana.livina' },
  ], autopilotProblems: { other: 'no_business_profile' },
    autopilotDiagnostics: { other: { code: 'no_business_profile', account: '@lain', profiles: ['Lain'], profileName: 'Lain', detail: 'Profil Lain (@lain) belum cocok.' } },
    maintenance: [{ machine: 'VM-1', at: new Date(NOW).toISOString(), items: [{ id: 'flow-window', label: 'Google Flow', state: 'failed', note: 'Proyek belum terbuka.' }] }] }));
  assert.deepEqual(list.filter(item => item.scope === 'profile').map(item => [item.profileName, item.account, item.title]), [
    ['Diana', '@diana.livina', 'Profil Diana (@diana.livina): 1 render gagal'],
    ['ASIKO', '@lamonganasi', 'Profil ASIKO (@lamonganasi): 1 posting TikTok perlu keputusanmu'],
    ['Diana', '@diana.livina', 'Profil Diana (@diana.livina): 1 posting TikTok dicoba lagi otomatis'],
    ['Lain', '@lain', 'Profil Lain (@lain): Autopilot menunggu profil bisnis'],
  ]);
  const shared = list.find(item => item.scope === 'shared')!;
  assert.match(shared.title, /^Mesin bersama \(VM-1\):/);
  assert.match(shared.body, /Profil terdampak: Profil Diana \(@diana\.livina\), Profil ASIKO \(@lamonganasi\)/);
});
