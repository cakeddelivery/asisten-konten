import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { addColumnIfMissing, ensureWorkspaceTables } from '../src/lib/workspace-store';
import { chooseScreenMachine, machineFreshnessLabel } from '../src/components/remote-screen';

// Concurrent migration (review PR #59, Sedang 9): two processes adding the
// same column at once — the loser sees "duplicate column" and carries on.
test('addColumnIfMissing: adds once, duplicate-column race is success, other errors throw', () => {
  const dir = mkdtempSync(join(tmpdir(), 'asiko-migration-'));
  try {
    const path = join(dir, 'test.db');
    const a = new DatabaseSync(path);
    const b = new DatabaseSync(path);
    a.exec('CREATE TABLE job(id TEXT PRIMARY KEY)');
    // Both connections read the schema before either alters (the race).
    assert.equal(addColumnIfMissing(a, 'job', 'slot_id TEXT'), true);
    assert.equal(addColumnIfMissing(b, 'job', 'slot_id TEXT'), false,
      'already there on the second connection: no throw');
    // Simulate the tighter race: schema read says missing, ALTER says duplicate.
    const racing = {
      prepare: () => ({ all: () => [{ name: 'id' }] }),
      exec: () => { throw new Error('duplicate column name: slot_id'); },
    };
    assert.equal(addColumnIfMissing(racing, 'job', 'slot_id TEXT'), false);
    const broken = {
      prepare: () => ({ all: () => [{ name: 'id' }] }),
      exec: () => { throw new Error('disk I/O error'); },
    };
    assert.throws(() => addColumnIfMissing(broken, 'job', 'slot_id TEXT'), /disk I\/O/);
    assert.throws(() => addColumnIfMissing(a, 'job; DROP TABLE job', 'x TEXT'),
      /invalid_migration_identifier/);
    const columns = (a.prepare('PRAGMA table_info(job)').all() as { name: string }[])
      .map(item => item.name);
    assert.deepEqual(columns, ['id', 'slot_id']);
    a.close(); b.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('ensureWorkspaceTables is idempotent across connections', () => {
  const dir = mkdtempSync(join(tmpdir(), 'asiko-migration-'));
  try {
    const path = join(dir, 'test.db');
    const a = new DatabaseSync(path);
    const b = new DatabaseSync(path);
    ensureWorkspaceTables(a);
    ensureWorkspaceTables(b);
    ensureWorkspaceTables(a);
    const tables = (a.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as { name: string }[])
      .map(item => item.name);
    assert.deepEqual(tables, ['user_workspace', 'workspace']);
    a.close(); b.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// Screen machine selection (review PR #59, Sedang 6): never stale, never
// silently the first machine, unknown freshness is not fresh.
test('chooseScreenMachine: named stale/unknown machine never opens, no silent fallback', () => {
  const fresh = { machine: 'VM-1', busy: false, screen: true, fresh: true, reportedAt: Date.now() };
  const stale = { machine: 'VM-2', busy: false, screen: true, fresh: false, reportedAt: 1000 };
  const unknown = { machine: 'VM-3', busy: false, screen: true };
  assert.deepEqual(chooseScreenMachine([fresh, stale], 'VM-1'), { machine: 'VM-1', warning: '' });
  const staleChoice = chooseScreenMachine([fresh, stale], 'VM-2');
  assert.equal(staleChoice.machine, '', 'stale named machine does not open the fresh one instead');
  assert.match(staleChoice.warning, /VM-2/);
  assert.match(staleChoice.warning, /basi/);
  const unknownChoice = chooseScreenMachine([unknown], 'VM-3');
  assert.equal(unknownChoice.machine, '', 'unknown freshness is not fresh');
  assert.match(unknownChoice.warning, /tidak diketahui/);
  assert.equal(chooseScreenMachine([fresh], 'VM-9').machine, '', 'unknown machine never falls back');
});

test('chooseScreenMachine: unnamed opens working machine, else VPS, never empty picker', () => {
  const a = { machine: 'VM-1', busy: false, screen: true, fresh: true, reportedAt: Date.now() };
  const b = { machine: 'DESKTOP-1', busy: true, screen: true, fresh: true, reportedAt: Date.now() };
  const stale = { machine: 'VM-2', busy: false, screen: true, fresh: false };
  assert.deepEqual(chooseScreenMachine([a, stale]), { machine: 'VM-1', warning: '' },
    'exactly one eligible machine opens');
  assert.equal(chooseScreenMachine([a, b]).machine, 'DESKTOP-1', 'working machine is the default');
  assert.equal(chooseScreenMachine([b, a]).machine, 'DESKTOP-1');
  const idle = { ...b, busy: false };
  assert.equal(chooseScreenMachine([idle, a]).machine, 'VM-1', 'none working: VPS default');
  assert.equal(chooseScreenMachine([idle]).machine, 'DESKTOP-1', 'only PC fresh: PC opens, picker not empty');
  assert.equal(chooseScreenMachine([stale]).machine, '');
  assert.deepEqual(chooseScreenMachine([]), { machine: '', warning: '' });
  assert.equal(machineFreshnessLabel(a), 'laporan segar');
  assert.match(machineFreshnessLabel({ ...stale, reportedAt: Date.now() - 90_000 }), /basi \(90 detik lalu\)/);
});

test('open_chrome input parses and stale Singleton locks clear only when Chrome dead', async () => {
  const { parseInput } = await import('../src/lib/remote-screen');
  assert.deepEqual(parseInput({ type: 'open_chrome' }), { type: 'open_chrome' });
  const { clearStaleSingletonLocks } = await import('../connector/platform.mjs');
  const { mkdtempSync, writeFileSync, symlinkSync, existsSync, lstatSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'asiko-singleton-'));
  writeFileSync(join(dir, 'Cookies'), 'session-data');
  writeFileSync(join(dir, 'SingletonCookie'), 'x');
  writeFileSync(join(dir, 'SingletonSocket'), 'x');
  symlinkSync('host-4242', join(dir, 'SingletonLock'));
  assert.deepEqual(clearStaleSingletonLocks(dir, () => true), [], 'live Chrome keeps locks');
  assert.ok(lstatSync(join(dir, 'SingletonLock')).isSymbolicLink());
  assert.equal(clearStaleSingletonLocks(dir, () => false).length, 3);
  assert.throws(() => lstatSync(join(dir, 'SingletonLock')));
  assert.ok(existsSync(join(dir, 'Cookies')), 'profile/session untouched');
});
