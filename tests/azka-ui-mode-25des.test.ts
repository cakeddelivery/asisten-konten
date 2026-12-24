import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { azkaCapabilitySummary, filterAzkaHealth, isAzkaUi } from '../src/lib/azka-ui-mode';
import { queueLabel, queueWaitReason } from '../src/lib/draft-status';
import { crewOf } from '../src/lib/virtual-office';
import { productionBlockers } from '../src/lib/production-health';

const NOW = Date.parse('2026-12-25T02:39:00+07:00');
const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const item = (over: Record<string, unknown> = {}) => ({
  draftId: 'd1', scheduledAt: new Date(NOW + 3600_000).toISOString(),
  state: 'queued', reason: null, ...over,
}) as never;

test('mode azka UI: hanya flag/status azka aktif yang menyembunyikan elemen Flow lama', () => {
  assert.equal(isAzkaUi(true), true);
  assert.equal(isAzkaUi({ azka: { enabled: true, healthy: true, detail: '', todayScenes: 0, updatedAt: NOW } }), true);
  assert.equal(isAzkaUi(false), false);
  assert.equal(isAzkaUi({ azka: { enabled: false, healthy: false, detail: '', todayScenes: 0, updatedAt: 0 } }), false);
  assert.equal(isAzkaUi(undefined), false);
});

test('kapabilitas azka: satu status render azka + posting TikTok, tanpa kredit/Flow/mesin render', () => {
  const caps = azkaCapabilitySummary({
    azka: { enabled: true, healthy: true, detail: 'siap', todayScenes: 12, updatedAt: NOW,
      dailyCap: 300, estimatedVideosLeft: 96,
      account: { aktif: true, paket: 'Paket 1 hari', berlakuSampai: NOW + 20 * 3600_000 } },
    machines: [{ machine: 'VM-POSTING', fresh: true }, { machine: 'DESKTOP-BASI', fresh: false }],
    queue: [item({ state: 'ready', reason: 'tiktok_scheduled' })],
    health: [],
  }, NOW);
  const text = caps.map(cap => `${cap.label}: ${cap.text}`).join(' | ');
  assert.match(text, /Render azka/);
  assert.match(text, /scene 12\/300/);
  assert.match(text, /Posting TikTok.*VM-POSTING/);
  assert.doesNotMatch(text, /kredit|Google Flow|DESKTOP-BASI|saldo/i);
});

test('label antrean azka: alasan lama Flow/storyboard/mesin jadi bahasa polos azka; flag off tetap lama', () => {
  for (const reason of ['storyboard_qc_fix', 'insufficient_credits', 'no_profile',
    'higher_priority_machine_available', 'active_flow_slot_on_other_machine', 'flow_not_ready']) {
    const label = queueLabel(item({ reason }), 'off', '', true)!;
    assert.doesNotMatch(label.text, /Flow|storyboard|kredit|mesin prioritas|connector menyala/i, reason);
    assert.match(label.text, /azka/i, reason);
  }
  assert.equal(queueLabel(item({ state: 'rendering' }), 'off', '', true)?.text, 'Sedang dibuat azka');
  assert.equal(queueWaitReason(item({ reason: 'storyboard_qc_fix' }), true), null);
  // Flag off: perilaku lama persis.
  assert.match(queueLabel(item({ reason: 'storyboard_qc_fix' }), 'ok')!.text, /storyboard/i);
  assert.match(queueLabel(item({ reason: 'insufficient_credits' }), 'ok')!.text, /kredit Flow/i);
});

test('health azka: maintenance Flow lama disembunyikan, posting + azka tetap tampil', () => {
  const blockers = productionBlockers({
    now: NOW, queue: [], lastReportAt: NOW, credits: [0],
    azka: { enabled: true, healthy: true, detail: 'siap', updatedAt: NOW, todayScenes: 1 },
    maintenance: [{ machine: 'VM-1', at: new Date(NOW).toISOString(), items: [
      { id: 'flow-window', label: 'Google Flow', state: 'failed', note: 'Proyek belum terbuka.' },
      { id: 'tiktok-window', label: 'TikTok', state: 'failed', note: 'Jendela TikTok belum siap.' },
    ] }],
  });
  assert.ok(!blockers.some(b => /flow/i.test(b.title + b.body)), JSON.stringify(blockers));
  assert.ok(blockers.some(b => /TikTok/.test(b.title + b.body)));
  const filtered = filterAzkaHealth([
    { key: 'pc-offline:x' }, { key: 'flow-no-credit:x' }, { key: 'signed-out:flow:a' },
    { key: 'maintenance-failed:VM:flow-window' }, { key: 'azka-lane' }, { key: 'post-stopped:x' },
  ]);
  assert.deepEqual(filtered.map(b => b.key), ['azka-lane', 'post-stopped:x']);
});

test('virtual office azka: Dewi/Bima/Joko bicara azka, bukan Flow/PC/storyboard; flag off lama', () => {
  const crew = crewOf({
    code: 'flow_host_unavailable',
    azka: { enabled: true, healthy: true, detail: 'siap', todayScenes: 3, updatedAt: NOW },
    queue: [item({ state: 'rendering', title: 'Mukena' })],
    health: [],
  } as never, NOW);
  const text = crew.map(c => `${c.task} ${c.bubble} ${c.note}`).join(' | ');
  assert.doesNotMatch(text, /Google Flow|PC connector|Connector mati|storyboard|kredit Flow/i);
  assert.match(text, /azka/i);
  const legacy = crewOf({ code: 'flow_host_unavailable', queue: [], health: [] }, NOW);
  assert.match(legacy.map(c => c.bubble).join(' '), /Connector mati/);
});

test('permukaan azka terhubung ke prop server dan elemen usang digerbangi mode azka', () => {
  const page = read('src/app/dashboard/[[...section]]/page.tsx');
  assert.match(page, /azkaLaneEnabled\(\)/);
  assert.match(page, /azkaMode=/);
  const workspace = read('src/components/workspace.tsx');
  // Tab Google Flow + slot Flow + storyboard gate + kredit manual hanya non-azka.
  assert.match(workspace, /azkaMode/);
  assert.match(workspace, /azkaMode \? \[\] : \[\['flow','Google Flow'\]/);
  assert.match(workspace, /\{!azka && <details className="draft-section draft-manual"/);
  const studio = read('src/components/studio-media.tsx');
  assert.match(studio, /azkaMode/);
  assert.match(studio, /Memeriksa azka/);
  assert.match(studio, /!azka && job\?\.billing/);
  const css = read('src/app/globals.css');
  assert.match(css, /@media \(pointer:coarse\)\{[^\n]*\.seg button,\.seg a\{min-height:44px/);
});
