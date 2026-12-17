import assert from 'node:assert/strict';
import test from 'node:test';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bundleVersion, createMaintenance, removeOld, selfUpdate } from '../connector/maintenance.mjs';
import { connectorFiles, connectorVersion, tarGz } from '../src/lib/connector-bundle';
import { maintenanceBlockers, productionBlockers } from '../src/lib/production-health';
import { maintenanceOf } from '../src/lib/production-health-server';
import { blockerNotices } from '../src/lib/notifier';
import { runServerMaintenance, spareFiles } from '../src/lib/server-maintenance';
import { locatePrompt, parseLocateAnswer, parseLocateRequest } from '../src/lib/ui-locate';

const temp = () => mkdtempSync(join(tmpdir(), 'asiko-maint-'));
const HOUR = 3600_000;

test('a maintenance run reports every check; repairs and failures are kept as events, a fixed failure closes', async () => {
  const dir = temp();
  let clock = Date.parse('2026-12-06T03:00:00Z');
  let windowDead = true;
  const checks = [
    { id: 'chrome', label: 'Jendela Chrome connector', run: async () => windowDead ? { state: 'repaired', note: 'Jendela vps-1 dinyalakan ulang.' } : { state: 'ok', note: '1 jendela menjawab.' } },
    { id: 'flow', label: 'Google Flow', run: async () => [{ id: 'flow:vps-1', state: windowDead ? 'failed' : 'ok', note: 'Flow belum siap.' }] },
    { id: 'tiktok', label: 'Halaman upload TikTok Studio', run: async () => null },
    { id: 'disk', label: 'Ruang disk connector', run: async () => { throw new Error('statfs gagal'); } },
  ];
  const agent = createMaintenance({ checks, file: join(dir, 'maintenance.json'), now: () => clock });
  const first = await agent.run('jadwal');
  assert.deepEqual(first.items.map((item: { id: string; state: string }) => [item.id, item.state]),
    [['chrome', 'repaired'], ['flow:vps-1', 'failed'], ['disk', 'failed']]);
  assert.match(first.items[2].note, /statfs gagal/);
  assert.deepEqual(agent.report()!.events.map((event: { id: string; state: string }) => [event.id, event.state]),
    [['chrome', 'repaired'], ['flow:vps-1', 'failed'], ['disk', 'failed']]);
  // Kept on disk: a restarted connector still reports them.
  const again = createMaintenance({ checks: [], file: join(dir, 'maintenance.json'), now: () => clock });
  assert.equal(again.report()!.events.length, 3);
  windowDead = false;
  clock += HOUR;
  await agent.run('flow');
  const events = agent.report()!.events.map((event: { id: string; state: string }) => [event.id, event.state]);
  assert.deepEqual(events, [['chrome', 'repaired'], ['disk', 'failed']]);
  // An event older than a day is forgotten (the repair of the first run; the failure was seen again an hour later).
  clock += 23.5 * HOUR;
  assert.deepEqual(agent.report()!.events.map((event: { id: string }) => event.id), ['disk']);
  rmSync(dir, { recursive: true, force: true });
});

test('a post that went through closes the failures of TikTok steps; an adaptation is an event of its own', () => {
  const clock = Date.parse('2026-12-06T03:00:00Z');
  const agent = createMaintenance({ checks: [], now: () => clock });
  agent.note({ id: 'tiktok:post', label: 'Tampilan TikTok Studio', state: 'failed', note: 'Tombol Post tidak ditemukan.' });
  agent.note({ id: 'tiktok:caption', label: 'Tampilan TikTok Studio', state: 'adapted', note: 'Kolom caption ditemukan lagi.' });
  agent.resolve('tiktok:');
  assert.deepEqual(agent.report()!.events.map((event: { id: string; state: string }) => [event.id, event.state]), [['tiktok:caption', 'adapted']]);
});

test('the connector and the server compute the same version for the same files, whatever the line endings', () => {
  const dir = temp();
  cpSync(join(process.cwd(), 'connector'), dir, { recursive: true });
  const server = connectorVersion(connectorFiles(join(process.cwd(), 'connector')));
  assert.equal(bundleVersion(dir), server);
  assert.match(server, /^[0-9a-f]{16}$/);
  // A Windows checkout (CRLF) is the same version; a changed file is not.
  writeFileSync(join(dir, 'account-pick.mjs'), readFileSync(join(dir, 'account-pick.mjs'), 'utf8').replace(/\n/g, '\r\n'));
  assert.equal(bundleVersion(dir), server);
  writeFileSync(join(dir, 'account-pick.mjs'), readFileSync(join(dir, 'account-pick.mjs'), 'utf8') + '\n// changed');
  assert.notEqual(bundleVersion(dir), server);
  // Logs and the connector's own data never count.
  rmSync(join(dir, 'account-pick.mjs')); cpSync(join(process.cwd(), 'connector', 'account-pick.mjs'), join(dir, 'account-pick.mjs'));
  writeFileSync(join(dir, 'connector.log'), 'run');
  assert.equal(bundleVersion(dir), server);
  rmSync(dir, { recursive: true, force: true });
});

test('self-update: the server\'s connector replaces the running one only after every module loads; the old one is kept', async () => {
  const dir = temp();
  const app = join(dir, 'app');
  mkdirSync(app);
  writeFileSync(join(app, 'connector.mjs'), '// old version\n');
  const files = connectorFiles(join(process.cwd(), 'connector'));
  const fetchImpl = (async (url: string, init: { headers: Record<string, string> }) => {
    assert.equal(url, 'https://asiko.test/api/connector/bundle');
    assert.equal(init.headers.authorization, 'Bearer asikoc_x');
    return new Response(new Uint8Array(tarGz(files)));
  }) as unknown as typeof fetch;
  const version = await selfUpdate({ appDir: app, server: 'https://asiko.test/', auth: 'Bearer asikoc_x', fetchImpl });
  assert.equal(version, connectorVersion(files));
  assert.equal(bundleVersion(app), version);
  assert.equal(readFileSync(join(app + '.prev', 'connector.mjs'), 'utf8'), '// old version\n');
  rmSync(dir, { recursive: true, force: true });
});

test('self-update: a bundle whose module does not load replaces nothing', async () => {
  const dir = temp();
  const app = join(dir, 'app');
  mkdirSync(app);
  writeFileSync(join(app, 'connector.mjs'), '// old version\n');
  const files = [{ path: 'connector.mjs', bytes: Buffer.from('// new\n') }, { path: 'broken.mjs', bytes: Buffer.from('export const x = ;\n') }];
  const fetchImpl = (async () => new Response(new Uint8Array(tarGz(files)))) as unknown as typeof fetch;
  await assert.rejects(selfUpdate({ appDir: app, server: 'https://asiko.test', auth: 'Bearer x', fetchImpl }));
  assert.equal(readFileSync(join(app, 'connector.mjs'), 'utf8'), '// old version\n');
  assert.ok(!existsSync(app + '.next') && !existsSync(app + '.prev'));
  rmSync(dir, { recursive: true, force: true });
});

test('old temporary files are removed, new ones kept', async () => {
  const dir = temp();
  writeFileSync(join(dir, 'old.mp4'), 'x'.repeat(100));
  writeFileSync(join(dir, 'new.mp4'), 'y');
  const old = (Date.now() - 2 * 24 * HOUR) / 1000;
  utimesSync(join(dir, 'old.mp4'), old, old);
  assert.equal(await removeOld([dir, join(dir, 'missing')], 24 * HOUR), 100);
  assert.ok(!existsSync(join(dir, 'old.mp4')) && existsSync(join(dir, 'new.mp4')));
  rmSync(dir, { recursive: true, force: true });
});

test('Beranda: what the agent could not repair is urgent, what it repaired is a report told once', () => {
  const now = Date.parse('2026-12-06T05:00:00Z');
  const reports = [{ machine: 'magy', at: '2026-12-06T04:30:00Z',
    items: [{ id: 'flow:vps-1', label: 'Google Flow', state: 'failed' as const, note: 'Flow di jendela vps-1 belum siap.' }, { id: 'disk', label: 'Ruang disk connector', state: 'ok' as const, note: '20 GB kosong.' }],
    events: [{ at: '2026-12-06T04:00:00Z', id: 'tiktok:post', label: 'Tampilan TikTok Studio', state: 'adapted' as const, note: 'TikTok mengubah tampilan tombol Post. Asiko menemukannya lagi.' },
      { at: '2026-12-06T04:30:00Z', id: 'flow:vps-1', label: 'Google Flow', state: 'failed' as const, note: 'Flow di jendela vps-1 belum siap.' },
      { at: '2026-12-05T01:00:00Z', id: 'chrome', label: 'Jendela Chrome connector', state: 'repaired' as const, note: 'Lama.' }] }];
  const blockers = maintenanceBlockers(reports, now);
  assert.deepEqual(blockers.map(item => [item.level, item.title, !!item.report]), [
    ['urgent', 'Mesin bersama (magy): agent perawatan gagal: Google Flow', false],
    ['warn', 'Mesin bersama (magy): agent perawatan menyesuaikan diri: Tampilan TikTok Studio', true],
  ]);
  assert.match(blockers[0].body, /belum siap\. Diperiksa .*WIB\./);
  assert.match(blockers[0].href, /^\/dashboard\/layar\?machine=magy/);
  // In the whole health list, sorted urgent first; the phone hears the repair once and the failure every 3 hours.
  const all = productionBlockers({ now, queue: [], lastReportAt: now, maintenance: reports });
  assert.equal(all[0].key, 'maintenance-failed:magy:flow:vps-1');
  const notices = blockerNotices(all);
  assert.deepEqual(notices.map(item => [item.title.startsWith('⚠️') ? 'problem' : item.title.startsWith('✅') ? 'repaired' : item.title, item.every]),
    [['problem', 3 * HOUR], ['repaired', undefined]]);
});

test('the server reads a connector\'s maintenance report defensively', () => {
  assert.deepEqual(maintenanceOf(undefined), []);
  const one = maintenanceOf({ maintenance: { at: '2026-12-06T04:30:00Z', items: [{ id: 'disk', label: 'Disk', state: 'ok', note: 'ok' }, { id: 1, state: 'ok' }, { id: 'x', state: 'weird' }], events: 'no' } });
  assert.deepEqual(one, [{ machine: undefined, at: '2026-12-06T04:30:00Z', items: [{ id: 'disk', label: 'Disk', state: 'ok', note: 'ok' }], events: [] }]);
  assert.equal(maintenanceOf({ maintenance: [{ machine: 'magy', items: [] }, { machine: 'pc', items: [] }] }).length, 2);
});

test('the server makes room by itself: old releases and database copies, never the running release or the newest two', () => {
  const removed: string[] = [];
  let free = 0.5e9;
  const listing: Record<string, { path: string; time: number }[]> = {
    '/home/ubuntu': ['asko-release-a', 'asko-release-b', 'asko-release-c', 'asko-release-d', 'asko-data'].map((name, i) => ({ path: '/home/ubuntu/' + name, time: i })),
    '/home/ubuntu/asko-backup/daily': ['asko-2026-12-01.sqlite', 'asko-2026-12-02.sqlite', 'asko-2026-12-03.sqlite'].map((name, i) => ({ path: '/home/ubuntu/asko-backup/daily/' + name, time: i })),
  };
  const disk = { free: () => free, remove: (path: string) => { removed.push(path); free += 0.6e9; }, list: (dir: string) => listing[dir] ?? [] };
  assert.deepEqual(spareFiles(disk, '/home/ubuntu/asko-release-a', '/home/ubuntu/asko-backup/daily'),
    ['/home/ubuntu/asko-release-b', '/home/ubuntu/asko-backup/daily/asko-2026-12-01.sqlite']);
  const before = process.cwd;
  process.cwd = () => '/home/ubuntu/asko-release-a';
  const prevBackup = process.env.ASKO_BACKUP_DIR, prevDb = process.env.ASKO_DB_PATH;
  process.env.ASKO_BACKUP_DIR = '/home/ubuntu/asko-backup/daily';
  process.env.ASKO_DB_PATH = '/home/ubuntu/asko-data/asko.sqlite';
  try {
    const report = runServerMaintenance(Date.parse('2026-12-06T05:00:00Z'), disk, '/home/ubuntu/asko-data');
    assert.equal(report.items![0].state, 'repaired');
    assert.match(report.items![0].note, /2 rilis\/backup lama dihapus, sekarang 1,7 GB kosong/);
    assert.equal(report.events!.length, 1);
    free = 0.2e9; listing['/home/ubuntu'] = [];
    listing['/home/ubuntu/asko-backup/daily'] = [];
    assert.equal(runServerMaintenance(Date.parse('2026-12-06T05:30:00Z'), { ...disk, remove: () => {} }, '/home/ubuntu/asko-data').items![0].state, 'failed');
  } finally {
    process.cwd = before;
    if (prevBackup === undefined) delete process.env.ASKO_BACKUP_DIR; else process.env.ASKO_BACKUP_DIR = prevBackup;
    if (prevDb === undefined) delete process.env.ASKO_DB_PATH; else process.env.ASKO_DB_PATH = prevDb;
  }
});

test('locating a moved element: only a PNG screenshot is sent, only a real box comes back', () => {
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(200)]);
  assert.deepEqual(parseLocateRequest({ step: 'post', want: 'the Post button', labels: ['Post', 'Posting'], image: png.toString('base64') })?.labels, ['Post', 'Posting']);
  assert.equal(parseLocateRequest({ step: 'post', want: 'the Post button', labels: [], image: Buffer.from('not a png at all, really not').toString('base64') }), null);
  assert.equal(parseLocateRequest({ step: 'Post!', want: 'the Post button', labels: [], image: png.toString('base64') }), null);
  assert.match(locatePrompt({ want: 'the Post button', labels: ['Post'] }), /Never guess[\s\S]*box_2d/);
  assert.deepEqual(parseLocateAnswer('```json\n{"found": true, "box_2d": [900, 800, 950, 900], "text": "Post"}\n```'), { found: true, box: [900, 800, 950, 900], text: 'Post' });
  assert.equal(parseLocateAnswer('{"found": true, "box_2d": [900, 800, 850, 900]}').found, false);
  assert.equal(parseLocateAnswer('{"found": false}').found, false);
  assert.equal(parseLocateAnswer('nonsense').found, false);
});

test('a finished render closes the Flow failure, in the last run as well, so the Beranda banner goes away', async () => {
  const maintenance = createMaintenance({ checks: [{ id: 'flow', label: 'Google Flow', run: async () => [{ id: 'flow:vps-1', state: 'failed', note: 'proyek Flow tidak bisa dibuka' }, { id: 'disk', label: 'Disk', state: 'ok', note: '22 GB' }] }] });
  await maintenance.run();
  assert.equal(maintenanceBlockers([{ ...maintenance.report()!, machine: 'magy' }], Date.now()).filter(b => b.level === 'urgent').length, 1);
  maintenance.resolve('flow:', 'Flow di jendela vps-1 bisa dipakai: video baru saja berhasil dirender.');
  const report = maintenance.report()!;
  assert.deepEqual(report.items.map((item: { state: string }) => item.state), ['ok', 'ok']);
  assert.equal(report.items[0].note, 'Flow di jendela vps-1 bisa dipakai: video baru saja berhasil dirender.');
  assert.equal(maintenanceBlockers([{ ...report, machine: 'magy' }], Date.now()).filter(b => b.level === 'urgent').length, 0);
});


test('partial maintenance run (resource-held): only the disk cleanup runs, other items kept', async () => {
  const ran: string[] = [];
  const checks = [
    { id: 'chrome', label: 'Jendela Chrome', run: async () => { ran.push('chrome'); return { state: 'ok', note: 'menjawab' }; } },
    { id: 'disk', label: 'Ruang disk', run: async () => { ran.push('disk'); return { state: 'ok', note: 'lega' }; } },
    { id: 'update', label: 'Versi connector', run: async () => { ran.push('update'); return { state: 'ok', note: 'sama' }; } },
  ];
  const agent = createMaintenance({ checks, now: () => Date.parse('2026-12-16T03:00:00Z') });
  await agent.run('jadwal');
  assert.deepEqual(ran, ['chrome', 'disk', 'update']);
  ran.length = 0;
  const partial = await agent.run('resource-held', { only: ['disk'] });
  assert.deepEqual(ran, ['disk'], 'probes and self-update do not run while held');
  assert.equal(partial.partial, true);
  assert.deepEqual(partial.items.map((item: { id: string }) => item.id).sort(), ['chrome', 'disk', 'update'],
    'previous items of checks not run are kept, not blanked');
  assert.equal(agent.report()!.partial, true);
});
