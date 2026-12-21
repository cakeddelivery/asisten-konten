import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { browserAccountId } from '../src/lib/browser-tiktok';
import {
  SCHEDULE_CLAIM_LEAD_MS, claimBrowserPost, enqueueDirectJob,
  finishBrowserPost, listDirectJobs,
} from '../src/lib/tiktok-direct-queue';
import { seedWorkspaceRow } from './seed-workspace';

import { CALENDAR, FINDER, LOCAL_PARTS, READ_SCHEDULE, SCHEDULE_FIELD, SCHEDULE_FIELDS, SELECTORS, setSchedule } from '../connector/tiktok-poster.mjs';

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');
const VIDEO = Buffer.from('00000020ftypisom' + 'x'.repeat(64));
const DRAFT = '11111111-1111-4111-8111-111111111111';
const id = (n: number) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;

function env(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'asko-schedule-date-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  Object.assign(process.env, {
    ASKO_PRIVATE_ORIGIN: 'https://asko.example',
    ASKO_DB_PATH: join(dir, 'test.sqlite'),
    ASKO_STORAGE_KEY: '0'.repeat(64),
    ASKO_PRIVATE_PASSWORD: 'test-password',
  });
  seedWorkspaceRow([DRAFT]);
  return dir;
}

// A Studio page whose schedule fields have no picker classes and show a
// month-name date: only the section-position finder can see them.
function studioSchedule(options: { adaptOnly?: boolean; calendarFailsOnce?: boolean } = {}) {
  const at = Date.parse('2026-12-19T08:00:00Z'); // 15.00 WIB
  const clicks: string[] = [];
  const adapted: string[] = [];
  let calendarCalls = 0;
  const rect = (text = '') => ({ x: 100, y: 100, w: 120, h: 36, text, disabled: false, checked: false });
  let clock = at;
  const page = {
    rand: () => 0.5,
    now: () => clock,
    sleep: async (ms: number) => { clock += ms; },
    async find(specs: { xpath?: string }[]) {
      if (specs === SELECTORS.scheduleOption) return { ...rect('Schedule'), checked: true };
      if (specs === SELECTORS.datePicker || specs === SELECTORS.timePicker) return null;
      if (specs[0]?.xpath?.includes('timepicker-left')) return rect('15');
      if (specs[0]?.xpath?.includes('timepicker-right')) return rect('00');
      return null;
    },
    async evaluate(expression: string) {
      if (expression === LOCAL_PARTS(at)) return { y: 2026, m: 12, d: 19, h: 15, min: 0 };
      if (expression.startsWith(SCHEDULE_FIELD)) return null;
      if (expression === SCHEDULE_FIELDS)
        return options.adaptOnly ? null : { date: rect('19 Des 2026'), time: rect('15:00') };
      if (expression.startsWith(CALENDAR)) {
        calendarCalls++;
        if (options.calendarFailsOnce && calendarCalls === 1) return { error: 'no_calendar' };
        return { x: 50, y: 50 };
      }
      if (expression === READ_SCHEDULE) return { date: '19 Des 2026', time: '15:00' };
      return null;
    },
    async adapt(step: string) { adapted.push(step); return rect(step); },
    async clickAt(x: number, y: number) { clicks.push(`${x},${y}`); },
    async press() {},
  };
  return { page, at, clicks, adapted };
}

test('schedule fields found by section position when picker classes and value shape are gone', async () => {
  const run = studioSchedule();
  const want = await setSchedule(run.page, run.at);
  assert.deepEqual(want, { y: 2026, m: 12, d: 19, h: 15, min: 0 });
  assert.deepEqual(run.adapted, [], 'no Gemini adapt needed');
});

test('calendar that does not open on the first click is reopened, not failed', async () => {
  const run = studioSchedule({ calendarFailsOnce: true });
  const want = await setSchedule(run.page, run.at);
  assert.equal(want.d, 19);
});

test('fields no finder can see fall back to Gemini adapt (schedule_date/schedule_time)', async () => {
  const run = studioSchedule({ adaptOnly: true });
  const want = await setSchedule(run.page, run.at);
  assert.equal(want.h, 15);
  assert.deepEqual(run.adapted, ['schedule_date', 'schedule_time']);
});

test('a container holding Now+Schedule does not read as checked (Now is the checked radio)', () => {
  const radio = (label: string, checked: boolean) => ({
    checked, value: label.toLowerCase(),
    closest: () => ({ innerText: label }),
    getAttribute: () => null,
  });
  const container = {
    isConnected: true, innerText: 'Now Schedule', disabled: false,
    matches: () => false,
    querySelectorAll: () => [radio('Now', true), radio('Schedule', false)],
    querySelector: () => radio('Now', true),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 40 }),
    scrollIntoView() {}, setAttribute() {}, getAttribute: () => null, contains: () => false,
  };
  const saved = { document: (globalThis as any).document, getComputedStyle: (globalThis as any).getComputedStyle };
  (globalThis as any).document = { querySelectorAll: () => [container], evaluate: () => ({ snapshotLength: 0 }) };
  (globalThis as any).getComputedStyle = () => ({ visibility: 'visible', display: 'block', opacity: '1' });
  try {
    const found = (0, eval)(FINDER)([{ css: '.when-to-post' }], null);
    assert.equal(found.checked, false, 'Schedule was never chosen: setSchedule must click it');
  } finally {
    (globalThis as any).document = saved.document;
    (globalThis as any).getComputedStyle = saved.getComputedStyle;
  }
});

test('hand-over retry is due while it can still be claimed (not at due-15min)', t => {
  env(t);
  const account = browserAccountId('diana.livina');
  const now = Date.parse('2026-12-19T05:00:00Z');
  const due = now + 32 * 60_000;
  enqueueDirectJob(id(1), account, 'Mukena Safwah Rayon Premium', due, 10, VIDEO, DRAFT, account, undefined, 'main');
  const claim = claimBrowserPost([account], now, { verify: true })!;
  assert.ok(claim.scheduleAt, 'claimed as a TikTok hand-over');
  finishBrowserPost(id(1), { ok: false, code: 'schedule_unavailable', step: 'schedule_date' }, now + 60_000, claim.leaseToken);
  const row = listDirectJobs().find(job => job.id === id(1))!;
  assert.ok((row.next_check ?? 0) <= due - SCHEDULE_CLAIM_LEAD_MS,
    `retry at ${row.next_check} must be claimable before due-${SCHEDULE_CLAIM_LEAD_MS}`);
  const retry = claimBrowserPost([account], row.next_check!, { verify: true })!;
  assert.equal(retry.id, id(1));
  assert.ok(retry.scheduleAt, 'the retry is again a native-schedule hand-over, not a post at airtime');
});

test('revive v27: schedule_date-burned videos get a fresh hand-over budget at once', t => {
  env(t);
  const account = browserAccountId('diana.livina');
  const due = Date.now() + 3 * 3600_000;
  enqueueDirectJob(id(2), account, 'Jas Hujan Gamis Syari', due, 10, VIDEO, DRAFT, account, undefined, 'main');
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  // The state the old finder left behind, on a DB from before v27.
  db.prepare(`UPDATE direct_job SET no_tiktok_schedule=1, schedule_attempts=8, next_check=? WHERE id=?`)
    .run(due, id(2));
  db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)').run(id(2), 'schedule_unavailable', 'tahap schedule_date');
  db.exec('ALTER TABLE direct_job DROP COLUMN schedule_revive_v27');
  db.close();
  const row = listDirectJobs().find(job => job.id === id(2))!;
  assert.equal(row.schedule_attempts, 0, 'fresh budget');
  assert.equal(row.next_check, 0, 'handed over again at once, no backoff wait');
  const claim = claimBrowserPost([account], Date.now(), { verify: true })!;
  assert.equal(claim.id, id(2));
  assert.ok(claim.scheduleAt, 'native schedule again after the fix lands');
});

test('release bumped; month-name dates recognised by the field finders', () => {
  assert.equal(read('connector/VERSION').trim(), '2026122102');
  assert.match(read('connector/brief-version.mjs'), /storyboard-window-21des-v37/);
  assert.match(read('src/lib/connector-brief.ts'), /2026122102/);
  const poster = read('connector/tiktok-poster.mjs');
  assert.match(poster, /SCHEDULE_FIELDS/, 'section-position field finder');
  assert.match(poster, /adapt\("schedule_date"\)/, 'adapt fallback for the date field');
  assert.match(poster, /jan\|feb\|mar/, 'month-name dates in the finders/readback');
});
