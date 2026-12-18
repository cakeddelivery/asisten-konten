import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { CONTENT_CHECK, SELECTORS, setSchedule } from '../connector/tiktok-poster.mjs';
import { flowReadyOf } from '../src/lib/connector-jobs';
import { ensureDirectJobTables } from '../src/lib/tiktok-direct-queue';

// Screenshot 2026-12-18 14.34 WIB: Tas/Mukena/Jas Hujan kept failing
// "pengecekan konten belum aktif", Jas Hujan Min schedule retried, chip
// "Flow belum siap", Gamis/Sepatu QC remake waiting. Target: ASIKO
// schedules content + yellow cart from now.

test('content-check switch is the one on its own row, never a neighbour switch', () => {
  const el = (innerText: string, x: number, y: number, extra: Record<string, unknown> = {}) => ({
    innerText, className: '', isConnected: true,
    getBoundingClientRect: () => ({ left: x, top: y, width: 44, height: 24 }),
    closest: () => null, contains: () => false, matches: () => false,
    querySelector: () => null, getAttribute: () => null, scrollIntoView() {},
    ...extra,
  });
  const label = el('Copyright check', 100, 500);
  const neighbourOn = el('', 600, 300, { getAttribute: (n: string) => n === 'aria-checked' ? 'true' : null });
  const ownOff = el('', 600, 500, { getAttribute: (n: string) => n === 'aria-checked' ? 'false' : null });
  const savedDoc = (globalThis as { document?: unknown }).document;
  const savedStyle = (globalThis as { getComputedStyle?: unknown }).getComputedStyle;
  (globalThis as { document?: unknown }).document = {
    querySelectorAll: (selector: string) =>
      selector.includes('switch') ? [neighbourOn, ownOff] : [label],
  };
  (globalThis as { getComputedStyle?: unknown }).getComputedStyle = () =>
    ({ visibility: 'visible', display: 'block', opacity: '1' });
  try {
    const state = (0, eval)(CONTENT_CHECK);
    assert.equal(state.on, false, 'reads its own OFF switch, not the ON neighbour above');
    assert.equal(state.y, 512);
  } finally {
    (globalThis as { document?: unknown }).document = savedDoc;
    (globalThis as { getComputedStyle?: unknown }).getComputedStyle = savedStyle;
  }
  const dialog = SELECTORS.contentChecksTurnOn.map(spec => spec.xpath ?? '').join('\n');
  assert.match(dialog, /copyright check/, 'copyright-check dialog Turn on is accepted');
  assert.match(dialog, /automatic content checks/);
  assert.ok(SELECTORS.aiLabelTurnOn.every(spec => spec.xpath?.includes("not(contains(., 'copyright check'))")),
    'AI dialog never takes the copyright dialog');
});

test('an already-chosen Schedule is never toggled off while waiting for its fields', async () => {
  let clock = 0;
  const clicks: [number, number][] = [];
  let datePolls = 0;
  const page = {
    rand: () => 0.5, now: () => clock,
    sleep: async (ms: number) => { clock += ms; },
    async find(specs: unknown) {
      if (specs === SELECTORS.scheduleOption)
        return { x: 10, y: 10, w: 80, h: 20, text: 'Schedule', disabled: false, checked: true };
      if (specs === SELECTORS.datePicker)
        return ++datePolls > 9 ? { x: 20, y: 20, w: 80, h: 20, text: '', disabled: false } : null;
      if (specs === SELECTORS.timePicker)
        return { x: 30, y: 30, w: 80, h: 20, text: '', disabled: false };
      if (Array.isArray(specs) && specs[0]?.xpath?.includes('timepicker'))
        return { x: 40, y: 40, w: 10, h: 10, text: '', disabled: false };
      return null;
    },
    async evaluate(expression: string) {
      if (expression.includes('getFullYear')) return { y: 2026, m: 12, d: 20, h: 9, min: 0 };
      if (expression.includes('month-title')) return { x: 50, y: 50 };
      if (expression.includes('date-picker-input')) return { date: '2026-12-20', time: '09:00' };
      return null;
    },
    async clickAt(x: number, y: number) { clicks.push([x, y]); },
    async press() {},
  };
  const want = await setSchedule(page, Date.parse('2026-12-20T02:00:00Z'));
  assert.deepEqual(want, { y: 2026, m: 12, d: 20, h: 9, min: 0 });
  assert.ok(!clicks.some(([x, y]) => x === 10 && y === 10), 'Schedule choice itself was not re-clicked');
});

test('Flow window reopened (OPEN/UNKNOWN) with fresh credits is ready; dead/signed-out is not', () => {
  const now = Date.now();
  const profile = (status: string) => ({
    status, account: 'asko@example.com',
    accounts: [{ account: 'asko@example.com', credits: 50, scanState: 'ready',
      creditsReadAt: new Date(now).toISOString() }],
  });
  assert.equal(flowReadyOf({ profiles: [profile('UNKNOWN')] } as never, now), true);
  assert.equal(flowReadyOf({ profiles: [profile('OPEN')] } as never, now), true);
  assert.equal(flowReadyOf({ profiles: [profile('DISCONNECTED')] } as never, now), false);
  assert.equal(flowReadyOf({ profiles: [profile('NEEDS_LOGIN')] } as never, now), false);
});

test('hand-overs burned by the content-check bug get a fresh budget once', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE direct_job(id TEXT PRIMARY KEY, account TEXT, caption TEXT, due INTEGER,
    duration REAL, state TEXT, media BLOB, publish_id TEXT, next_check INTEGER DEFAULT 0,
    draft_id TEXT, open_id TEXT, attempts INTEGER DEFAULT 0, no_tiktok_schedule INTEGER DEFAULT 0,
    schedule_attempts INTEGER DEFAULT 0);
    CREATE TABLE direct_job_error(id TEXT PRIMARY KEY, code TEXT NOT NULL, log_id TEXT);`);
  const due = Date.now() + 5 * 3600_000;
  db.prepare(`INSERT INTO direct_job(id,account,due,state,next_check,attempts,no_tiktok_schedule,schedule_attempts)
    VALUES('j1','browser:diana.livina',?,'scheduled',9999999999999,3,1,8)`).run(due);
  db.prepare(`INSERT INTO direct_job_error VALUES('j1','content_check_not_set','tahap content_check')`).run();
  ensureDirectJobTables(db);
  const row = db.prepare('SELECT no_tiktok_schedule,schedule_attempts,attempts,next_check FROM direct_job WHERE id=?')
    .get('j1') as Record<string, number>;
  assert.deepEqual({ ...row }, { no_tiktok_schedule: 0, schedule_attempts: 0, attempts: 0, next_check: 0 });
  db.close();
});

test('Flow home cards and Projects chip are found even as plain divs', () => {
  const source = readFileSync(new URL('../connector/flow-accounts.mjs', import.meta.url), 'utf8');
  assert.match(source, /querySelectorAll\('button,\[role=button\],a,\[role=link\],div,span,li'\)/);
  assert.match(source, /\[role=tab\],\[role=link\],div,span,li/);
});
