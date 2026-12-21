import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeScannedAccounts } from '../connector/flow-accounts.mjs';
import { CTA_ROTATION, captionCta, ctaLineFor, ctaVariant, ctaVariantIndex, shortCtaLine } from '../connector/product-lexicon.mjs';
import { buildScenes } from '../connector/flow-prompt.mjs';
import { sanitizeConnectorReport, flowReadyOf } from '../src/lib/connector-jobs';
import { chipLabelOf, flowAccountsOf, pcStateOf, profileFlowReady, queueLabel } from '../src/components/pc-status';

test('scan merge keeps remembered balance read-time and records why rescan failed', () => {
  const previous = [{ account: 'a@example.com', credits: 120, creditsReadAt: '2026-12-17T01:00:00.000Z' }];
  const scanned = [{ account: 'a@example.com', credits: null, scanState: 'no_project', scanReason: 'no_project', scannedAt: '2026-12-17T03:00:00.000Z' }];
  const [merged] = mergeScannedAccounts(previous, scanned);
  assert.equal(merged.credits, 120);
  assert.equal(merged.creditsReadAt, '2026-12-17T01:00:00.000Z', 'old balance is not re-stamped as live');
  assert.equal(merged.scanState, 'no_project');
  assert.equal(merged.scanReason, 'no_project');
  const [fresh] = mergeScannedAccounts(previous, [{ account: 'a@example.com', credits: 90, scanState: 'ready', scanReason: null }]);
  assert.equal(fresh.credits, 90);
  assert.ok(fresh.creditsReadAt, 'fresh read is stamped');
});

test('report sanitize keeps scan state/reason per account and window', () => {
  const clean = sanitizeConnectorReport({ machine: 'PC-1', profiles: [{
    id: 'pc-1', status: 'READY', account: 'a@example.com', credits: null,
    scanState: 'credits_unreadable', scanReason: 'credits_not_shown', scannedAt: '2026-12-17T03:00:00.000Z',
    accounts: [{ account: 'a@example.com', credits: null, scanState: 'no_project', scanReason: 'no_project', scannedAt: '2026-12-17T03:00:00.000Z' }],
  }] });
  const profile = clean.profiles[0] as Record<string, unknown>;
  assert.equal(profile.scanState, 'credits_unreadable');
  const account = (profile.accounts as Record<string, unknown>[])[0];
  assert.equal(account.scanState, 'no_project');
  assert.equal(account.scanReason, 'no_project');
});

test('siap render requires active balance read recently', () => {
  const now = Date.parse('2026-12-17T03:10:00.000Z');
  const unreadable = { id: 'pc-1', status: 'READY', account: 'a@example.com', credits: null,
    accounts: [{ account: 'a@example.com', credits: null, scanState: 'credits_unreadable', scanReason: 'credits_not_shown' }] };
  assert.equal(profileFlowReady(unreadable, now), false);
  assert.equal(flowReadyOf({ profiles: [unreadable] } as never, now), false);
  const stale = { id: 'pc-1', status: 'READY', account: 'a@example.com', credits: 500,
    accounts: [{ account: 'a@example.com', credits: 500, creditsReadAt: '2026-12-17T01:00:00.000Z', scanState: 'ready' }] };
  assert.equal(profileFlowReady(stale, now), false, 'stale balance is not readiness');
  const ready = { id: 'pc-1', status: 'READY', account: 'a@example.com', credits: 500,
    accounts: [{ account: 'a@example.com', credits: 500, creditsReadAt: '2026-12-17T03:05:00.000Z', scanState: 'ready' }] };
  assert.equal(profileFlowReady(ready, now), true);
  assert.equal(pcStateOf({ worker: { running: true, configured: true, renderer: true, busy: false, lastError: null }, profiles: [unreadable] }), 'warn');
});

test('dashboard distinguishes needs-login window and no-project account with read time', () => {
  const views = flowAccountsOf({ profiles: [
    { id: 'vps-1', status: 'NEEDS_LOGIN', credits: null, account: null, accounts: [], scanReason: 'needs_login' },
    { id: 'pc-1', status: 'READY', credits: null, account: 'a@example.com',
      accounts: [{ account: 'a@example.com', credits: 120, creditsReadAt: '2026-12-17T01:00:00.000Z', scanState: 'no_project', scanReason: 'no_project' }] },
  ] });
  const placeholder = views.find(view => view.placeholder)!;
  const account = views.find(view => view.account === 'a@example.com')!;
  assert.match(placeholder.note, /belum login/);
  assert.equal(placeholder.counted, false);
  assert.match(account.note, /belum ada proyek/);
  assert.match(account.readAt ?? '', /saldo dibaca/);
});

test('CTA rotation is deterministic per profile+schedule and never repeats back-to-back', () => {
  const seeds = [9, 15, 20].map(hour => `diana|2026-12-18T${String(hour).padStart(2, '0')}:00:00.000Z|draft-${hour}`);
  const lines = seeds.map(seed => ctaLineFor('fashion', 'Keranjang kuning', seed));
  assert.equal(new Set(lines).size, lines.length, 'consecutive slots differ: ' + lines.join(' | '));
  assert.equal(ctaLineFor('fashion', 'Keranjang kuning', seeds[0]), lines[0], 'same draft, same CTA');
  const all = CTA_ROTATION.map(variant => variant.line).join(' ');
  assert.match(all, /Coba cek sendiri, tulis di komen/);
  assert.match(all, /ketik MAU di komentar/);
  assert.ok(CTA_ROTATION.some(variant => /keranjang kuning/i.test(variant.line)), 'cart direction still in rotation');
  assert.ok(CTA_ROTATION.every(variant => !/Rp\s?\d|harga|diskon|gratis/i.test(variant.line + variant.caption + variant.short)), 'no price wording at all');
  // Caption and spoken CTA are the same variant for the same seed.
  for (const seed of seeds) {
    assert.equal(ctaVariant(seed).line, ctaLineFor('fashion', 'Keranjang kuning', seed));
    assert.equal(ctaVariant(seed).caption, captionCta('fashion', 'Keranjang kuning', seed));
    assert.equal(ctaVariant(seed).short, shortCtaLine('Keranjang kuning', seed));
  }
  assert.notEqual(ctaVariantIndex('diana|2026-12-18T09:00:00.000Z'), ctaVariantIndex('diana|2026-12-18T15:00:00.000Z'));
});

test('final spoken CTA uses the rotated variant, not always keranjang kuning', () => {
  const spoken = [9, 15, 20, 9].map((hour, index) => {
    const seed = `diana|2026-12-${18 + (index === 3 ? 1 : 0)}T${String(hour).padStart(2, '0')}:00:00.000Z|draft-${index}`;
    const plan = buildScenes({ persona: 'AFFILIATOR', title: 'Tas Tote Bag', cta: 'Keranjang kuning', seed,
      product: { name: 'Tas Tote Bag', knowledge: 'Bahan suede lembut', photo: true } }, { duration: 15, voice: 'female' });
    return plan.scenes.map(scene => scene.prompt).join(' ');
  });
  assert.ok(spoken.some(text => /komen|komentar/i.test(text)), 'comment CTA appears in rotation');
  assert.ok(spoken.every(text => /komen|komentar|keranjang kuning|checkout|simpan/i.test(text)), 'every video still ends with a CTA');
});

test('queued video waiting on storyboard: chip is not PC siap and label names the blocker', () => {
  const ready = { id: 'pc-1', status: 'READY', account: 'a@example.com', credits: 500,
    accounts: [{ account: 'a@example.com', credits: 500, creditsReadAt: new Date().toISOString(), scanState: 'ready' }] };
  const status = { worker: { running: true, configured: true, renderer: true, busy: false, lastError: null },
    profiles: [ready],
    queue: [{ draftId: 'd1', scheduledAt: new Date(Date.now() + 3600_000).toISOString(), state: 'not_queued' as const,
      reason: 'storyboard_qc_fix', detail: 'Scene Hook close-up produk perlu perbaiki (QC storyboard).' }] };
  assert.equal(pcStateOf(status), 'queue');
  assert.match(chipLabelOf(status), /storyboard\/QC/);
  assert.match(queueLabel(status.queue[0], 'queue')?.text ?? '', /Menunggu storyboard\/QC scene/);
  assert.equal(pcStateOf({ ...status, queue: [] }), 'ok', 'no held queue: PC siap is honest');
});

test('production check summary: autopilot, jobs, working machine, next schedule, waiting reason', async () => {
  const { productionCheckSummary } = await import('../src/components/pc-status');
  const summary = productionCheckSummary({
    autopilot: { lastRun: 1000, created: 3, lastCreatedAt: 900, problems: {} },
    scheduler: { lastRun: 2000, error: null },
    machines: [{ machine: 'DESKTOP-1', profiles: 1, renderer: true, busy: true }],
    queue: [
      { draftId: 'a', scheduledAt: '2026-12-17T12:00:00.000Z', state: 'rendering', reason: null, title: 'A' },
      { draftId: 'b', scheduledAt: '2026-12-17T13:00:00.000Z', state: 'not_queued', reason: 'storyboard_qc_fix', detail: 'Scene Hook perlu perbaiki', title: 'B' },
      { draftId: 'c', scheduledAt: '2026-12-17T11:00:00.000Z', state: 'ready', reason: null, title: 'C' },
      { draftId: 'd', scheduledAt: '2026-12-17T10:00:00.000Z', state: 'failed', reason: 'render_failed', title: 'D' },
    ],
  } as never);
  assert.equal(summary.autopilotCreated, 3);
  assert.deepEqual([summary.queued, summary.running, summary.done, summary.failed], [1, 1, 1, 1]);
  assert.deepEqual(summary.workingMachines, ['DESKTOP-1']);
  assert.equal(summary.nextTitle, 'C');
  assert.match(summary.waiting ?? '', /storyboard\/QC/);
});
