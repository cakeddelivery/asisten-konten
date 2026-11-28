import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { loadProfiles, saveProfiles } from '../connector/profiles-store.mjs';

function dir(t: { after: (fn: () => void) => void }) {
  const path = mkdtempSync(join(tmpdir(), 'asko-profiles-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}
const quiet = () => {};
const sesiA = [{ id: 'sesi-a', email: 'a@example.com', cdpPort: 9333 }];

test('profiles survive a save that fails halfway (full disk): the old file stays intact', t => {
  const root = dir(t);
  const file = join(root, 'profiles.json');
  assert.equal(saveProfiles(file, sesiA, quiet), true);
  // A directory where the temporary file should go makes the write fail, as a full disk would.
  mkdirSync(file + '.tmp');
  assert.equal(saveProfiles(file, [], quiet), false, 'the failure is reported, not thrown');
  assert.deepEqual(loadProfiles(file, quiet), sesiA, 'and the previous profiles are still there');
});

test('an empty or damaged profiles.json falls back to the backup, and without one the connector still starts', t => {
  const root = dir(t);
  const file = join(root, 'profiles.json');
  saveProfiles(file, sesiA, quiet);
  saveProfiles(file, [...sesiA, { id: 'sesi-b', email: 'b@example.com', cdpPort: 9334 }], quiet);
  writeFileSync(file, '');
  assert.deepEqual(loadProfiles(file, quiet), sesiA, 'the last good copy (.bak) is used');

  rmSync(file + '.bak');
  writeFileSync(file, '{"cut sh');
  assert.deepEqual(loadProfiles(file, quiet), [], 'no backup: start empty instead of crashing');
  assert.equal(existsSync(file), false);
  assert.ok(readdirSync(root).some(name => name.startsWith('profiles.json.rusak-')), 'the damaged file is kept aside');
  assert.deepEqual(loadProfiles(join(root, 'missing.json'), quiet), [], 'a missing file is an empty list');
});

test('a profiles.json written with a UTF-8 BOM is read', t => {
  const file = join(dir(t), 'profiles.json');
  writeFileSync(file, '﻿' + JSON.stringify(sesiA));
  assert.deepEqual(loadProfiles(file, quiet), sesiA);
  assert.equal(JSON.parse(readFileSync(file, 'utf8').slice(1))[0].id, 'sesi-a');
});
