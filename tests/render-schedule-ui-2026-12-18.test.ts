import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { chooseAccount, recordAccountProblem } from '../connector/account-pick.mjs';
import { mergeScannedAccounts } from '../connector/flow-accounts.mjs';
import { capabilitySummary, flowAccountsOf } from '../src/components/pc-status';
import { STORYBOARD_INFRA_CODES } from '../src/lib/storyboard-store';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('a broken window tries at most 3 accounts, never resting the whole pool', async () => {
  const candidates = Array.from({ length: 9 }, (_, i) => ({
    profile: { id: 'vps-1' }, account: `akun${i}@example.com`, authUser: i, credits: 50,
  }));
  const tried: string[] = [];
  const chosen = await chooseAccount(candidates, 30, {
    use: async (c: typeof candidates[number]) => { tried.push(c.account); return false; },
    readLive: async () => { throw new Error('unreachable'); },
    remember: () => {},
  });
  assert.equal(chosen, undefined);
  assert.equal(tried.length, 3, 'window fault proven after 3; 6 accounts stay untouched');
});

test('window-level faults rest briefly, account faults keep the long rest', () => {
  const now = 1_700_000_000_000;
  for (const code of ['project_open_failed', 'account_switch_failed', 'account_mismatch', 'account_not_in_window']) {
    const account: Record<string, unknown> = {};
    recordAccountProblem(account, code, now);
    assert.equal(account.restingUntil, now + 2 * 60_000, code);
  }
  const limited: Record<string, unknown> = {};
  recordAccountProblem(limited, 'flow_usage_limit', now);
  assert.ok(Number(limited.restingUntil) > now + 2 * 60_000, 'usage limit rests longer');
});

test('a scan proving an account ready clears its old problem and rest', () => {
  const previous = [{ account: 'a@example.com', authUser: 1, credits: 50,
    problem: 'account_mismatch', problemAt: 123, restingUntil: Date.now() + 30 * 60_000 }];
  const [merged] = mergeScannedAccounts(previous,
    [{ account: 'a@example.com', authUser: 2, credits: 50, creditsReadAt: new Date().toISOString() }]);
  assert.equal(merged.problem, undefined);
  assert.equal(merged.restingUntil, undefined);
  assert.equal(merged.authUser, 2, 'fresh /u/N mapping wins');
  // Age gate survives a balance read: only the owner in the window clears it.
  const [gated] = mergeScannedAccounts(
    [{ account: 'b@example.com', gate: 'AGE_RESTRICTED', problem: 'account_age_restricted' }],
    [{ account: 'b@example.com', credits: 50 }]);
  assert.equal(gated.gate, 'AGE_RESTRICTED');
});

test('panel counts ready-to-render, not merely has-credit, and shows resting', () => {
  const now = Date.parse('2026-12-18T14:27:00.000Z');
  const accounts = Array.from({ length: 9 }, (_, i) => ({
    account: `akun${i}@example.com`, credits: 50,
    creditsReadAt: new Date(now - 60_000).toISOString(), scanState: 'ready',
    ...(i < 7 ? { problem: 'account_mismatch', resting: true, restingUntil: now + 20 * 60_000 } : {}),
  }));
  const status = {
    code: 'ok', queue: [], health: [],
    machines: [{ name: 'VM-18-187-ubuntu', fresh: true }],
    profiles: [{ id: 'vps-1', machine: 'VM-18-187-ubuntu', fresh: true, status: 'READY',
      account: 'akun8@example.com', accounts }],
  } as never;
  const credit = capabilitySummary(status, now).find(item => item.key === 'credit');
  assert.equal(credit?.tone, 'warn');
  assert.match(credit?.text ?? '', /2 dari 9 akun di mesin segar siap render/);
  assert.match(credit?.text ?? '', /7 punya kredit segar tapi istirahat/);
  const resting = flowAccountsOf(status).find(view => view.account === 'akun0@example.com');
  assert.match(resting?.note ?? '', /istirahat sampai/);
});

test('storyboard infrastructure failures are classified apart from drawing failures', () => {
  for (const code of ['no_profile', 'flow_balance_wait', 'flow_not_ready', 'insufficient_credits'])
    assert.ok(STORYBOARD_INFRA_CODES.has(code), code);
  const store = read('src/lib/storyboard-store.ts');
  assert.match(store, /STORYBOARD_INFRA_CODES\.has\(code\)[\s\S]{0,600}attempts: Number\(scene\.attempts/,
    'infra failure requeues without consuming attempts');
  assert.match(store, /state='queued' AND \(claim_expires IS NULL OR claim_expires<\?\)/,
    'claim honours the not-before gate');
});

test('clicking a video auto-fullscreens; the connector screen cannot zoom wildly', () => {
  const thumb = read('src/components/video-thumb.tsx');
  assert.match(thumb, /requestFullscreen/);
  assert.match(thumb, /webkitEnterFullscreen/, 'iOS Safari fallback');
  assert.match(thumb, /export function FullscreenVideo/);
  for (const host of ['src/components/pc-status.tsx', 'src/components/studio-media.tsx'])
    assert.match(read(host), /FullscreenVideo/, host);
  const screen = read('src/components/remote-screen.tsx');
  assert.doesNotMatch(screen, /data-zoom|Perbesar|Pas layar/, 'zoom toggle removed');
  assert.match(screen, /<details className="screen-safe"/, 'safety card folded on mobile');
  const css = read('src/app/globals.css');
  assert.doesNotMatch(css, /screen-view\[data-zoom/);
  assert.match(css, /\.screen-view\{[^}]*touch-action:pan-y/, 'no pinch-zoom hijack on the live screen');
});

test('schedule hand-over keeps TikTok lead intact and revives burned budgets once', () => {
  const queue = read('src/lib/tiktok-direct-queue.ts');
  assert.match(queue, /schedule_revive_v22/, 'one-time revive column');
  assert.match(queue, /state='review' AND due<=\?[\s\S]{0,300}content_check_not_set/,
    'overdue pre-Post failures post at once, never uncertain outcomes');
  assert.doesNotMatch(queue.match(/schedule_revive_v22[\s\S]{0,1800}/)?.[0] ?? '',
    /'publication_uncertain'|'captcha_after_post'|'browser_post_interrupted'/,
    'uncertain outcomes are not revived');
  assert.match(queue, /SCHEDULE_MIN_LEAD_MS \+ 10 \* 60_000/,
    'hand-over claim leaves upload buffer beyond TikTok 15-minute minimum');
  assert.match(queue, /job\.due > now \+ SCHEDULE_MIN_LEAD_MS \+ 5 \* 60_000 \? tiktokScheduleTime/,
    'too-close videos post at their time instead of burning hand-over attempts');
  assert.match(queue, /Math\.max\(retryAt, now \+ 2 \* 60_000\)/,
    'retry floor stops the immediate re-claim burn loop');
});

test('native schedule: step visible, 12-hour picker, no-year date, cap never strands overdue', () => {
  const poster = read('connector/tiktok-poster.mjs');
  assert.match(poster, /want\.h % 12 \|\| 12/, '20.00 -> 8 + PM');
  assert.match(poster, /contains\(\., 'terjadwal'\)/, 'Allow dialog Indonesian variant');
  assert.match(poster, /ORDERED_NODE_SNAPSHOT_TYPE/, 'readback skips hidden duplicates');
  const scheduler = read('src/lib/production-scheduler.ts');
  assert.match(scheduler, /schedule_unavailable','ai_label_not_set','content_check_not_set'\]\.includes/,
    'failing schedule step reaches the queue UI');
  const queue = read('src/lib/tiktok-direct-queue.ts');
  assert.match(queue, /recent\.n < browserPostDailyMax\(\) \|\| !!overdue/, 'cap exempts overdue');
  assert.doesNotMatch(queue, /due=\?, next_check=\? WHERE id=\?`\)\.run\(Math\.max\(job\.due/,
    'retry never shifts the airtime');
});
