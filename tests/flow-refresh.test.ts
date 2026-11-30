import assert from 'node:assert/strict';
import test from 'node:test';
import { refreshAtOf } from '../connector/flow-refresh.mjs';
import { resetText } from '../src/components/pc-status';

test('Flow\'s refill time becomes an exact moment, and is shown on a 24-hour clock in Indonesian time', () => {
  process.env.TZ = 'Asia/Jakarta';
  const now = new Date('2026-11-29T16:53:00+07:00');
  // Daily, later today and earlier today (then tomorrow).
  assert.equal(refreshAtOf('9:33 PM', 'daily', now), new Date('2026-11-29T21:33:00+07:00').toISOString());
  assert.equal(refreshAtOf('7:52 AM', 'daily', now), new Date('2026-11-30T07:52:00+07:00').toISOString());
  assert.equal(refreshAtOf('Dec 1 at 3:49 PM', 'date', now), new Date('2026-12-01T15:49:00+07:00').toISOString());
  assert.equal(refreshAtOf('soon', 'daily', now), null);

  const at = refreshAtOf('1:46 PM', 'daily', now);
  assert.equal(resetText({ refresh: '1:46 PM', refreshKind: 'daily', refreshAt: at }, now), 'reset harian 13:46 WIB');
  assert.equal(resetText({ refresh: 'Dec 1 at 3:49 PM', refreshKind: 'date', refreshAt: refreshAtOf('Dec 1 at 3:49 PM', 'date', now) }, now), 'reset 1 Des 15:49 WIB');
  assert.equal(resetText({ refresh: '7:52 AM', refreshKind: 'daily' }, now), 'reset harian 07:52', 'an older connector: its own words on a 24-hour clock');
});
