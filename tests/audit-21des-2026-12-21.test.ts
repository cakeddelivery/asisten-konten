// Audit 2026-12-21 17.00 regression suite. Each block pins one diagnosis:
// storyboard loop, Flow denominator, Draft/CCTV/Layar labels, Pengguna
// 1 vs 2, Laporan vs Affiliate, TikTok Shop env, Desktop bootstrap.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { mapFlowFailCode } from '../connector/fail-code.mjs';
import { compareCandidatesForCredits, drawRotationFor, DRAW_MAX_ACCOUNTS } from '../connector/account-pick.mjs';
import { STORYBOARD_INFRA_CODES, STORYBOARD_MAX_ATTEMPTS } from '../src/lib/storyboard-store';
import { sceneFailureText, storyboardGate, type SceneGateState } from '../src/lib/storyboard-scenes';
import { machineReadyForStoryboard, machineReadyForRender } from '../src/lib/connector-machine-priority';
import { sanitizeConnectorReport } from '../src/lib/connector-jobs';
import { flowCreditSummary, flowCreditSummaryText } from '../src/lib/flow-credit-summary';
import { flowAccountsOf, profileFlowReady } from '../src/components/pc-status';
import { draftStatusOf, queueLabel } from '../src/lib/draft-status';
import { screenBusyOf, screenMachineBusyLabel } from '../src/components/remote-screen';
import { reportDefaultPeriod } from '../src/components/admin-reports';
import { desktopFallbackText, machineVersionRows } from '../src/lib/version-info';

const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const now = Date.parse('2026-12-21T10:00:00.000Z');
const fresh = new Date(now - 60_000).toISOString();

// --- 1) Storyboard Mukena loop -------------------------------------------
test('raw Flow failures map to known codes, never generic storyboard_failed', () => {
  assert.equal(mapFlowFailCode('You have reached your daily usage limit', 'storyboard_failed'), 'flow_usage_limit');
  assert.equal(mapFlowFailCode('prompt refused by safety filter', 'storyboard_failed'), 'flow_policy_refused');
  assert.equal(mapFlowFailCode('locator.click: Timeout 30000ms exceeded', 'storyboard_failed'), 'flow_render_timeout');
  assert.equal(mapFlowFailCode('button not found: Generate', 'storyboard_failed'), 'flow_ui_changed');
  assert.equal(mapFlowFailCode('quote exceeds max_credits', 'storyboard_failed'), 'flow_quote_exceeded');
  assert.equal(mapFlowFailCode('storyboard_thumbnail_overlay_failed', 'storyboard_failed'), 'storyboard_finish_failed');
  assert.equal(mapFlowFailCode('storyboard_lease_lost', 'storyboard_failed'), 'lease_lost');
  assert.equal(mapFlowFailCode('something entirely new', 'storyboard_failed'), 'storyboard_failed');
});

test('draw candidates: positive > unread > zero; rotation bounded, non-account codes do not rotate', () => {
  const sorted = [{ credits: 0 }, { credits: null }, { credits: 5 }, { credits: 50 }]
    .sort(compareCandidatesForCredits).map(item => item.credits);
  assert.deepEqual(sorted, [50, 5, null, 0]);
  assert.equal(DRAW_MAX_ACCOUNTS, 4);
  for (const code of ['flow_usage_limit', 'flow_policy_refused', 'flow_render_timeout',
    'flow_ui_changed', 'flow_quote_exceeded', 'flow_not_ready'])
    assert.equal(drawRotationFor(code).rotate, true, code);
  assert.ok(drawRotationFor('flow_usage_limit').restMs >= 30 * 60_000);
  for (const code of ['prompt_missing', 'product_reference_unavailable', 'storyboard_finish_failed'])
    assert.equal(drawRotationFor(code).rotate, false, code);
});

test('storyboard_failed consumes attempts (bounded fallback); platform codes stay infra', () => {
  assert.equal(STORYBOARD_INFRA_CODES.has('storyboard_failed'), false);
  assert.equal(STORYBOARD_INFRA_CODES.has('storyboard_finish_failed'), false);
  assert.equal(STORYBOARD_INFRA_CODES.has('flow_quote_exceeded'), true);
  assert.equal(STORYBOARD_INFRA_CODES.has('flow_usage_limit'), true);
  assert.equal(STORYBOARD_MAX_ATTEMPTS, 3);
  const store = read('src/lib/storyboard-store.ts');
  assert.match(store, /scene\.source === 'server-fallback'/);
  assert.match(store, /qc='pass' AND COALESCE\(source,''\)<>'server-fallback'/);
  const panel = read('src/components/storyboard.tsx');
  assert.match(panel, /server-fallback/);
});

test('storyboard lastError survives sanitize; unknown code collapses to storyboard_failed', () => {
  const ok = sanitizeConnectorReport({ worker: { lastError: 'storyboard: flow_usage_limit' } });
  assert.equal((ok.worker as { lastError?: string }).lastError, 'storyboard: flow_usage_limit');
  const bad = sanitizeConnectorReport({ worker: { lastError: 'storyboard: made_up_code' } });
  assert.equal((bad.worker as { lastError?: string }).lastError, 'storyboard: storyboard_failed');
});

test('gate shows error/machine/retry; fallback QC fix is never approvable wording', () => {
  const scene: SceneGateState = { key: 'hook', state: 'queued', qc: 'pending', owner: 'pending',
    error: 'infra:flow_usage_limit', machine: 'VM-18-187-ubuntu', attempts: 2 };
  assert.match(sceneFailureText(scene), /flow_usage_limit/);
  assert.match(sceneFailureText(scene), /VM-18-187-ubuntu/);
  assert.match(sceneFailureText(scene), /percobaan gambar 2 dari 3/);
  const scenes: SceneGateState[] = (['hook', 'tryon', 'model', 'detail', 'cta', 'thumbnail'] as const)
    .map(key => key === 'hook' ? scene
      : { key, state: 'ready', qc: 'pass' as const, owner: 'pending' as const });
  const gate = storyboardGate(scenes, 'auto');
  assert.equal(gate.ok, false);
  if (!gate.ok) {
    assert.match(gate.detail, /flow_usage_limit/);
    assert.match(gate.detail, /akun Flow bergilir/);
    assert.match(gate.detail, /kredit video belum dipakai/);
  }
  const fix = scenes.map(item => item.key === 'hook'
    ? { ...item, state: 'ready', qc: 'fix' as const, qcAttempts: 3, source: 'server-fallback' } : item);
  const fixGate = storyboardGate(fix, 'auto');
  assert.equal(fixGate.ok, false);
  if (!fixGate.ok) assert.match(fixGate.detail, /tidak pernah bisa disetujui masuk render/);
});

test('machineReadyForStoryboard needs no video balance but rejects resting/problem/gate', () => {
  const base = { machine: 'VM-1', fresh: true,
    worker: { running: true, configured: true, renderer: true } };
  const zero = { ...base, profiles: [{ status: 'READY', account: 'a@example.com',
    accounts: [{ account: 'a@example.com', credits: 0, creditsReadAt: fresh }] }] };
  assert.equal(machineReadyForStoryboard(zero as never), true);
  assert.equal(machineReadyForRender(zero as never), false);
  const unread = { ...base, profiles: [{ status: 'READY', account: 'a@example.com',
    accounts: [{ account: 'a@example.com', credits: null }] }] };
  assert.equal(machineReadyForStoryboard(unread as never), true);
  for (const bad of [{ resting: true }, { restingUntil: Date.now() + 60_000 },
    { problem: 'flow_usage_limit' }, { gate: 'AGE_RESTRICTED' }]) {
    const report = { ...base, profiles: [{ status: 'READY', account: 'a@example.com',
      accounts: [{ account: 'a@example.com', credits: 10, creditsReadAt: fresh, ...bad }] }] };
    assert.equal(machineReadyForStoryboard(report as never), false, JSON.stringify(bad));
  }
  const route = read('src/app/api/connector/jobs/route.ts');
  assert.match(route, /machineReadyForStoryboard/);
});

// --- 2) Flow saldo segar tapi 0 siap; header vs daftar --------------------
test('blockedCredit: fresh balance but resting is not ready, label says so', () => {
  const profiles = [{ id: 'p1', status: 'READY', fresh: true, account: 'a@example.com', credits: 50,
    creditsReadAt: fresh, scanState: 'ready',
    accounts: [{ account: 'a@example.com', credits: 50, creditsReadAt: fresh,
      scanState: 'ready', resting: true, restingUntil: now + 30 * 60_000 }] }];
  const summary = flowCreditSummary(profiles as never, now);
  assert.equal(summary.readyCredit, 0);
  assert.equal(summary.blockedCredit, 1);
  assert.match(flowCreditSummaryText(summary), /0 dari 1 akun di mesin segar siap render/);
  assert.match(flowCreditSummaryText(summary), /punya kredit segar tapi istirahat\/bermasalah \(bukan siap\)/);
  assert.equal(profileFlowReady(profiles[0] as never, now), false);
});

test('denominator: stale-only and placeholder are named, not counted; list dedupe matches summary', () => {
  const profiles = [
    { id: 'p1', status: 'READY', fresh: true, account: 'a@example.com', credits: 50,
      creditsReadAt: fresh, scanState: 'ready',
      accounts: [{ account: 'a@example.com', credits: 50, creditsReadAt: fresh, scanState: 'ready' }] },
    { id: 'p2', status: 'READY', fresh: false, account: 'b@example.com', credits: 50,
      creditsReadAt: fresh, scanState: 'ready',
      accounts: [{ account: 'b@example.com', credits: 50, creditsReadAt: fresh, scanState: 'ready' },
        { account: 'a@example.com', credits: 50, creditsReadAt: fresh, scanState: 'ready' }] },
    { id: 'p3', status: 'NEEDS_LOGIN', fresh: true, account: null, credits: null },
  ];
  const summary = flowCreditSummary(profiles as never, now);
  assert.equal(summary.total, 1);
  assert.equal(summary.staleOnlyAccounts, 1);
  assert.equal(summary.placeholderWindows, 1);
  assert.match(flowCreditSummaryText(summary), /tidak dihitung/);
  const views = flowAccountsOf({ profiles } as never, now);
  assert.equal(views.filter(view => view.counted && !view.placeholder).length, summary.total);
  assert.equal(views.filter(view => view.placeholder).length, 1);
  assert.equal(views.find(view => view.account === 'b@example.com')?.counted, false);
  assert.equal(views.filter(view => view.account === 'a@example.com').length, 1);
  assert.equal(views.find(view => view.account === 'a@example.com')?.counted, true);
});

// --- 3) Draft/CCTV/Layar ---------------------------------------------------
test('canonical draft status: queue wins over raw job; empty is Status belum terbaca', () => {
  const queued = { draftId: 'd1', scheduledAt: new Date(now + 3600_000).toISOString(),
    state: 'ready' as const, reason: 'tiktok_scheduled' };
  const status = draftStatusOf(queued as never, { state: 'failed', error: 'flow_usage_limit' });
  assert.equal(status.source, 'queue');
  assert.equal(status.state, 'ready');
  assert.equal(status.jobError, undefined);
  assert.equal(draftStatusOf(undefined, undefined).text, 'Status belum terbaca');
  assert.equal(queueLabel(undefined, 'ok'), undefined);
  const cctv = read('src/components/studio-media.tsx');
  assert.match(cctv, /draftStatusOf\(queued, job/);
  assert.match(cctv, /\?drafts=/);
  assert.doesNotMatch(cctv, /jobLabels/);
  const route = read('src/app/api/connector/jobs/route.ts');
  assert.match(route, /listConnectorJobsForDrafts/);
  assert.match(read('src/components/pc-status.tsx'), /export \{ autoRetryWaitingText, draftStatusOf/);
});

test('Layar: stale busy frame does not lock; label is sibuk, not merender', () => {
  assert.equal(screenBusyOf({ busy: 'render', at: now - 60_000 }, now), null);
  assert.equal(screenBusyOf({ busy: 'render', at: now - 1_000 }, now), 'render');
  assert.match(screenMachineBusyLabel(true), /sibuk \(render\/storyboard\/posting\)/);
  assert.doesNotMatch(read('src/components/remote-screen.tsx'), /' · merender'/);
});

// --- 4) Pengguna 1 vs 2 -----------------------------------------------------
test('admin users shows Total akun and Pengguna non-admin denominators', () => {
  const src = read('src/components/admin-users.tsx');
  assert.match(src, /Total akun \(termasuk super admin\)/);
  assert.match(src, /Pengguna non-admin/);
});

// --- 5) Laporan vs Affiliate ------------------------------------------------
test('Laporan defaults to a whole Jakarta year with semantic note', () => {
  // 2026-12-31 20:00 UTC is already 2027 in Jakarta.
  assert.deepEqual(reportDefaultPeriod(Date.parse('2026-12-31T20:00:00.000Z')),
    { year: 2027, month: null });
  const src = read('src/components/admin-reports.tsx');
  assert.match(src, /sepanjang waktu/);
  assert.match(src, /ditandai lunas/);
});

test('affiliate tiles from status, referral JOIN, payout lunas UI, atomic money paths', () => {
  const panel = read('src/components/affiliate-panel.tsx');
  assert.match(panel, /status\.holdDays/);
  assert.match(panel, /rupiah\(status\.minPayout\)/);
  assert.doesNotMatch(panel, /<b>7 hari<\/b>/);
  assert.match(panel, /Tandai lunas/);
  assert.match(panel, /method: 'PATCH'/);
  const lib = read('src/lib/affiliate.ts');
  assert.match(lib, /JOIN app_user referred/);
  assert.match(lib, /payout_requested/);
  assert.match(lib, /listRequestedAffiliatePayouts/);
  assert.match(lib, /BEGIN IMMEDIATE/);
  assert.match(lib, /addEntryIn\(db/);
  const api = read('src/app/api/affiliate/route.ts');
  assert.match(api, /adminPayouts/);
  const payment = read('src/app/api/admin/users/route.ts');
  assert.match(payment, /BEGIN IMMEDIATE/);
  assert.match(payment, /setAccountPlanIn\(db/);
  assert.match(payment, /recordAffiliateCommissionIn\(db/);
});

// --- 6) TikTok Shop ----------------------------------------------------------
test('TikTok Shop docs replace-not-append + restart + verify; UI optional non-browser', () => {
  const docs = read('docs/tiktok-shop-setup.md');
  assert.match(docs, /grep -v -E/);
  assert.match(docs, /systemctl restart asko/);
  assert.match(docs, /configured: true/);
  assert.match(docs, /missing: \[\]/);
  assert.match(docs, /bukan blocker browser/);
  assert.doesNotMatch(docs, />> "\$R\/\.env\.production\.local"/);
  const ui = read('src/components/tiktok-shop-settings.tsx');
  assert.match(ui, /opsional, non-browser/);
  assert.match(ui, /keranjang kuning lewat Chrome TikTok Studio tetap jalan/);
});

// --- 7) Desktop + version ----------------------------------------------------
test('Desktop bootstrap once; fallback claimed only when VPS fresh+latest', () => {
  const bundle = { release: 2026122104 };
  const rows = machineVersionRows([
    { machine: 'VM-18-187-ubuntu', fresh: true, release: 2026122104, reportedAt: now },
    { machine: 'DESKTOP-TU2JAL8', fresh: true, release: 2026121910, reportedAt: now,
      update: { state: 'off' } },
  ], bundle, now);
  const text = desktopFallbackText(rows) ?? '';
  assert.match(text, /VPS fallback \(VPS segar, versi terbaru\)/);
  assert.match(text, /bootstrap manual sekali/);
  const staleVps = machineVersionRows([
    { machine: 'VM-18-187-ubuntu', fresh: false, release: 2026122104, reportedAt: now - 3600_000 },
    { machine: 'DESKTOP-TU2JAL8', fresh: true, release: 2026121910, reportedAt: now },
  ], bundle, now);
  assert.match(desktopFallbackText(staleVps) ?? '', /belum terbukti/);
});

test('connector candidate is 2026122104 / mukena-selasa-21des-v39 everywhere', () => {
  assert.equal(read('connector/VERSION').trim(), '2026122104');
  assert.match(read('connector/brief-version.mjs'), /mukena-selasa-21des-v39/);
  assert.match(read('connector/brief-version.mjs'), /2026122104/);
  assert.match(read('src/lib/connector-brief.ts'), /mukena-selasa-21des-v39/);
  assert.match(read('src/lib/connector-brief.ts'), /2026122104/);
});
