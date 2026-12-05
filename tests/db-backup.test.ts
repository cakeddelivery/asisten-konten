import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { BACKUP_KEEP, backupDatabase, backupFolder, latestBackup } from '../src/lib/db-backup';
import { productionBlockers } from '../src/lib/production-health';

test('one complete copy of the database a day, the newest few kept, next to the data folder', t => {
  const dir = mkdtempSync(join(tmpdir(), 'asko-backup-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  mkdirSync(join(dir, 'asko-data'));
  process.env.ASKO_DB_PATH = join(dir, 'asko-data', 'asko.sqlite');
  delete process.env.ASKO_BACKUP_DIR;
  const db = new DatabaseSync(process.env.ASKO_DB_PATH);
  db.exec("CREATE TABLE note(text TEXT); INSERT INTO note VALUES ('halo')");
  db.close();
  assert.equal(backupFolder(), join(dir, 'asko-backup', 'daily'));
  const day = Date.parse('2026-12-05T03:00:00Z');
  const first = backupDatabase(day);
  assert.ok(first && existsSync(first));
  assert.equal(backupDatabase(day + 3600_000), undefined, 'once a day');
  const copy = new DatabaseSync(first!);
  assert.deepEqual(copy.prepare('SELECT text FROM note').all().map(row => ({ ...row })), [{ text: 'halo' }], 'a readable, complete copy');
  copy.close();
  for (let i = 1; i <= BACKUP_KEEP + 3; i++) backupDatabase(day + i * 24 * 3600_000);
  const kept = readdirSync(backupFolder()!).sort();
  assert.equal(kept.length, BACKUP_KEEP);
  assert.equal(kept.at(-1), 'asko-2026-12-15.sqlite');
  assert.ok(latestBackup()!.file.endsWith('asko-2026-12-15.sqlite'));
});

test('no daily copy for two days is told on the dashboard, but not on a fresh start', () => {
  const now = Date.parse('2026-12-05T12:00:00Z');
  const keys = (input: Partial<Parameters<typeof productionBlockers>[0]>) => productionBlockers({ now, queue: [], lastReportAt: now, ...input }).map(item => item.key);
  assert.deepEqual(keys({ backupAt: null, upSince: now - 3 * 3600_000 }), ['backup-stale']);
  assert.deepEqual(keys({ backupAt: null, upSince: now - 600_000 }), [], 'just started');
  assert.deepEqual(keys({ backupAt: now - 50 * 3600_000, upSince: 0 }), ['backup-stale']);
  assert.deepEqual(keys({ backupAt: now - 20 * 3600_000, upSince: 0 }), []);
  assert.deepEqual(keys({}), [], 'not known (the dashboard without server facts)');
});
