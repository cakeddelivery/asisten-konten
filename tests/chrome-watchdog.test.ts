import assert from 'node:assert/strict';
import { lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { chromeDeathNote, classifyChromeDeath, nextWatchdogReopen, profileWasUsed, watchdogBackoffMs } from '../connector/chrome-watchdog.mjs';
import { clearStaleSingletonLocks } from '../connector/platform.mjs';
import { linuxInstallerScript } from '../src/lib/connector-installer';

const used = { id: 'vps-1', cdpPort: 9400, status: 'DISCONNECTED', accounts: [{ account: 'a@example.com' }] };

test('watchdog reopens a used dead window by itself, one at a time', () => {
  assert.equal(profileWasUsed(used), true);
  assert.equal(nextWatchdogReopen([used], {})?.id, 'vps-1');
  // A brand-new, never-opened profile is not auto-opened.
  const fresh = { id: 'vps-2', cdpPort: 9401, status: 'DISCONNECTED' };
  assert.equal(profileWasUsed(fresh), false);
  assert.equal(nextWatchdogReopen([fresh], {}), undefined);
  // Answering, held, busy (render/post), and backoff all wait.
  assert.equal(nextWatchdogReopen([used], { answering: new Set(['vps-1']) }), undefined);
  assert.equal(nextWatchdogReopen([used], { held: true }), undefined);
  assert.equal(nextWatchdogReopen([used], { busy: true }), undefined);
  const now = 1_000_000;
  assert.equal(nextWatchdogReopen([{ ...used, chromeReopenNextAt: now + 60_000 }], { now }), undefined);
  assert.equal(nextWatchdogReopen([{ ...used, chromeReopenNextAt: now - 1 }], { now })?.id, 'vps-1');
  // Guard-closed windows are watchdog-eligible too.
  assert.equal(nextWatchdogReopen([{ id: 'vps-1', cdpPort: 9400, status: 'DISCONNECTED', guardClosed: true }], {})?.id, 'vps-1');
});

test('watchdog backoff grows and caps at 15 minutes', () => {
  assert.equal(watchdogBackoffMs(0), 60_000);
  assert.equal(watchdogBackoffMs(1), 120_000);
  assert.equal(watchdogBackoffMs(2), 300_000);
  assert.equal(watchdogBackoffMs(99), 900_000);
});

test('chrome death is classified to a known code with a human note', () => {
  assert.equal(classifyChromeDeath('chrome_not_started: Gtk-WARNING: cannot open display: :99'), 'display_unavailable');
  assert.equal(classifyChromeDeath('Missing X server or $DISPLAY'), 'display_unavailable');
  assert.equal(classifyChromeDeath('profile is in use by another process'), 'profile_locked');
  assert.equal(classifyChromeDeath('killed SIGKILL'), 'chrome_killed');
  assert.equal(classifyChromeDeath('chrome_exited'), 'chrome_exited');
  assert.equal(classifyChromeDeath('whatever'), 'chrome_unreachable');
  assert.match(chromeDeathNote('display_unavailable'), /Xvfb/);
  assert.match(chromeDeathNote('nope'), /tidak menjawab/);
});

test('singleton locks clear when the named pid is not this profile Chrome', t => {
  const dir = mkdtempSync(join(tmpdir(), 'asiko-singleton-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'SingletonCookie'), 'x');
  writeFileSync(join(dir, 'SingletonSocket'), 'x');
  symlinkSync('host-4242', join(dir, 'SingletonLock'));
  // Live owner of this profile keeps its locks.
  assert.deepEqual(clearStaleSingletonLocks(dir, () => true), []);
  assert.ok(lstatSync(join(dir, 'SingletonLock')).isSymbolicLink());
  // Dead or pid-reused owner: locks clear, profile/session untouched.
  writeFileSync(join(dir, 'Preferences'), '{}');
  assert.equal(clearStaleSingletonLocks(dir, () => false).length, 3);
  assert.equal(readFileSync(join(dir, 'Preferences'), 'utf8'), '{}');
});

test('linux installer: Chrome survives connector restart and Xvfb picks a free display', () => {
  const script = linuxInstallerScript('https://asiko.example', 'a'.repeat(32));
  assert.match(script, /KillMode=process/);
  assert.match(script, /xvfb-run/);
  assert.match(script, /--auto-servernum/);
  assert.match(script, /ASKO_OPEN_PROFILES_ON_START=1/);
});

test('connector wires the watchdog and never flips a live Chrome to DISCONNECTED', () => {
  const source = readFileSync(join(process.cwd(), 'connector/connector.mjs'), 'utf8');
  assert.match(source, /chromeWatchdog/);
  assert.match(source, /nextWatchdogReopen/);
  assert.match(source, /markChromeDead/);
  assert.match(source, /chromeDeadReason/);
  // Transient inspect failure with CDP answering keeps the window usable.
  assert.match(source, /await chromeAnswers\(profile\.cdpPort\)/);
  // Maintenance chrome check includes used DISCONNECTED profiles.
  assert.match(source, /profileWasUsed\(p\)/);
});

test('stale VPS accounts stay in the panel beside fresh Desktop accounts', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'asiko-vps-panel-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  process.env.ASKO_DB_PATH = join(dir, 'db.sqlite');
  const { readConnectorStatus, recordConnectorStatus } = await import('../src/lib/connector-jobs');
  const { flowAccountsOf } = await import('../src/components/pc-status');
  const now = Date.now();
  // VPS reported 10 minutes ago (stale), Desktop just now (fresh).
  recordConnectorStatus({ machine: 'VM-18-187-ubuntu', profiles: [{ id: 'vps-1', status: 'DISCONNECTED',
    chromeDeadReason: 'chrome_killed', account: 'vps@example.com',
    accounts: [{ authUser: 0, account: 'vps@example.com', credits: null, scanState: 'credits_unreadable', scanReason: 'project_open_failed' }] }],
    worker: { running: true, configured: true, renderer: true, busy: false } }, now - 10 * 60_000);
  recordConnectorStatus({ machine: 'DESKTOP-TU2JAL8', profiles: [{ id: 'pc-1', status: 'READY',
    account: 'pc@example.com',
    accounts: [{ authUser: 0, account: 'pc@example.com', credits: 50, creditsReadAt: new Date(now).toISOString(), scanState: 'ready' }] }],
    worker: { running: true, configured: true, renderer: true, busy: false } }, now);
  const status = readConnectorStatus(now)!.status as never;
  const view = flowAccountsOf(status);
  const vps = view.find(item => item.account === 'vps@example.com');
  const pc = view.find(item => item.account === 'pc@example.com');
  assert.ok(vps, 'VPS account must not vanish behind the fresh Desktop');
  assert.equal(vps.machine, 'VM-18-187-ubuntu');
  assert.equal(vps.stale, true);
  assert.match(vps.note, /laporan mesin basi/);
  assert.match(vps.note, /proyek Flow tidak bisa dibuka/);
  assert.equal(pc?.credits, 50);
  assert.equal(pc?.stale, false);
});

test('VPS scan keeps the account email and known accounts across Chrome restarts', () => {
  const flow = readFileSync(join(process.cwd(), 'connector/flow-accounts.mjs'), 'utf8');
  // NO_CREDIT_LINK still returns who is signed in.
  assert.match(flow, /state: 'NO_CREDIT_LINK', credits: null, account/);
  const connector = readFileSync(join(process.cwd(), 'connector/connector.mjs'), 'utf8');
  // open() no longer wipes the known account list.
  assert.equal(/profile\.accounts = \[\]/.test(connector), false);
  // Swap-only hold does not block the balance scan (recovery path).
  assert.match(connector, /swapOnlyHeld/);
});
