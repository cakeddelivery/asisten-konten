import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('audit: .env.example carries no secret values', () => {
  const env = read('.env.example');
  for (const key of ['TIKTOK_CLIENT_SECRET','GEMINI_API_KEY','ASKO_AI_API_KEY','ASKO_PRIVATE_PASSWORD','ASKO_STORAGE_KEY','ASKO_VAPID_PRIVATE_KEY']) {
    assert.match(env, new RegExp(`^${key}=$`, 'm'), key + ' must be empty in .env.example');
  }
});

test('audit: portal defaults to light and motion respects reduced motion', () => {
  const css = read('src/app/globals.css');
  assert.doesNotMatch(css, /@media \(prefers-color-scheme:dark\)/);
  assert.match(read('src/lib/theme.ts'), /dataset\.theme=t==='dark'\?'dark':'light'/);
  assert.match(css, /\.help-details-body\{[^}]*transition:grid-template-rows/);
  assert.match(css, /@media \(prefers-reduced-motion:reduce\)\{\.help-details-body/);
});

test('audit: warnings per profile stay visible, maintenance report folds below', () => {
  const ui = read('src/components/urgent-alerts.tsx');
  assert.match(ui, /useState\(true\)/);
  assert.ok(ui.indexOf('warn-alerts') < ui.indexOf('maintenance-report'));
  assert.match(ui, /<details className="maintenance-report">/);
  const css = read('src/app/globals.css');
  assert.doesNotMatch(css, /\.warn-head small\{display:none\}/);
  assert.match(css, /\.urgent-alerts h3,\.warn-alerts h3\{/);
});

test('audit: non-urgent descriptions fold, urgent slot actions stay visible', () => {
  assert.match(read('src/components/ui.tsx'), /export function HelpDetails/);
  const slots = read('src/components/account-slots.tsx');
  assert.match(slots, /HelpDetails title="Cara kerja & keamanan slot"/);
  assert.ok(slots.indexOf('slot.overPlanLimit') < slots.indexOf('account-slot-detail'));
  assert.ok(slots.indexOf('Hubungkan ke akun terdeteksi') < slots.indexOf('account-slot-detail'));
  assert.match(read('src/components/flow-pool.tsx'), /HelpDetails title="Cara Autopilot bekerja"/);
});

test('audit: cookie/session storage endpoint is disabled with admin purge', () => {
  const route = read('src/app/api/integrations/browser-session/route.ts');
  assert.match(route, /session_storage_disabled/);
  assert.match(route, /status: 410/);
  assert.doesNotMatch(route, /storeBrowserSession/);
  assert.match(route, /purgeBrowserSessions/);
});

test('audit: connector local API rejects foreign host and cross-site origin', () => {
  const connector = read('connector/connector.mjs');
  assert.match(connector, /forbidden_host/);
  assert.match(connector, /forbidden_origin/);
  assert.match(connector, /sec-fetch-site/);
  assert.equal(read('connector/VERSION').trim(), '2026121707');
});

test('audit: calendar overflow count is truthful', () => {
  const workspace = read('src/components/workspace.tsx');
  assert.doesNotMatch(workspace, /\[\.\.\.\(byDay\.get\(day\)\?\?\[\]\),item\]\.slice\(0,5\)/);
  assert.match(workspace, /dayItems\.length-5/);
});

test('audit: machine priority wired into claims, ready needs known fresh balance', async () => {
  const route = read('src/app/api/connector/jobs/route.ts');
  assert.match(route, /higher_priority_machine_available/);
  assert.equal((route.match(/priorityWait\(a\.machine/g) ?? []).length, 4);
  const { machineReadyForRender } = await import('../src/lib/connector-machine-priority');
  const base = { machine: 'PC', fresh: true,
    worker: { running: true, configured: true, renderer: true, busy: false } };
  const withCredits = (credits: unknown, creditsReadAt?: number) => ({
    ...base, profiles: [{ id: 'pc-1', status: 'OPEN', account: 'a@b.co', credits, creditsReadAt }] });
  assert.equal(machineReadyForRender(withCredits(100, Date.now()) as never), true);
  assert.equal(machineReadyForRender(withCredits(null) as never), false);
  assert.equal(machineReadyForRender(withCredits(100, Date.now() - 10 * 60_000) as never), false);
});

test('audit: manual job create is idempotent per draft (no double render/post)', () => {
  const route = read('src/app/api/connector/jobs/route.ts');
  assert.match(route, /ensureConnectorJob\(parsed\.data\.draftId/);
  assert.doesNotMatch(route, /createConnectorJob\(parsed/);
  assert.match(read('src/lib/connector-jobs.ts'), /ensureConnectorJob[\s\S]{0,200}BEGIN IMMEDIATE/);
});

test('audit: binding fail-closed for foreign account, link clears other profile', () => {
  const autopilot = read('src/lib/autopilot.ts');
  assert.match(autopilot, /list\.length === 1 && !production\.tiktokUsername/);
  assert.match(read('src/lib/profiles.ts'), /One TikTok account belongs to exactly one business profile/);
  assert.match(read('src/lib/storyboard-store.ts'), /thumbnail_overlay_failed/);
});
