import { existsSync, readdirSync, rmSync, statSync, statfsSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { backupFolder } from './db-backup';
import type { MaintenanceItem, MaintenanceReport } from './production-health';

// THE SERVER'S OWN MAINTENANCE (the connector has its own: connector/maintenance.mjs). Every 30 minutes the server
// checks the disk its database lives on. When room runs short it makes room by itself: older release folders
// (asko-release-*, never the running one or the two newest) and database copies beyond the newest two. The result
// is a report like the connector's, shown on the Beranda (lib/production-health maintenanceBlockers).

const GB = 1e9;
const gb = (bytes: number) => (bytes / GB).toFixed(1).replace('.', ',') + ' GB';
let last: MaintenanceReport | undefined;
let events: (MaintenanceItem & { at: string })[] = [];

type Disk = { free: (path: string) => number; remove: (path: string) => void; list: (dir: string) => { path: string; time: number }[] };
const realDisk: Disk = {
  free: path => { const info = statfsSync(/*turbopackIgnore: true*/ path); return Number(info.bavail) * Number(info.bsize); },
  remove: path => rmSync(/*turbopackIgnore: true*/ path, { recursive: true, force: true }),
  list: dir => existsSync(/*turbopackIgnore: true*/ dir) ? readdirSync(/*turbopackIgnore: true*/ dir).map(name => join(dir, name))
    .map(path => ({ path, time: statSync(/*turbopackIgnore: true*/ path).mtimeMs })) : [],
};

// What could go to make room: old releases first, then old database copies.
export function spareFiles(disk: Pick<Disk, 'list'>, current = process.cwd(), backups = backupFolder()) {
  const releases = disk.list(dirname(current)).filter(item => /^asko-release-/.test(basename(item.path)) && item.path !== current)
    .sort((a, b) => b.time - a.time).slice(2);
  const copies = backups ? disk.list(backups).filter(item => /^asko-\d{4}-\d{2}-\d{2}\.sqlite$/.test(basename(item.path))).sort((a, b) => b.time - a.time).slice(2) : [];
  return [...releases, ...copies].map(item => item.path);
}

export function runServerMaintenance(now = Date.now(), disk: Disk = realDisk, dataDir = process.env.ASKO_DB_PATH && isAbsolute(process.env.ASKO_DB_PATH) ? dirname(process.env.ASKO_DB_PATH) : undefined): MaintenanceReport {
  const items: MaintenanceItem[] = [];
  if (dataDir) {
    try {
      const free = disk.free(dataDir);
      if (free >= 2 * GB) items.push({ id: 'server-disk', label: 'Ruang disk server', state: 'ok', note: `${gb(free)} kosong.` });
      else {
        const spare = spareFiles(disk);
        for (const path of spare) { try { disk.remove(path); } catch { /* the next one may still make room */ } }
        const after = disk.free(dataDir);
        items.push(after >= GB
          ? { id: 'server-disk', label: 'Ruang disk server', state: spare.length ? 'repaired' : 'ok', note: spare.length ? `Ruang disk server tinggal ${gb(free)}; ${spare.length} rilis/backup lama dihapus, sekarang ${gb(after)} kosong.` : `${gb(after)} kosong.` }
          : { id: 'server-disk', label: 'Ruang disk server', state: 'failed', note: `Ruang disk server tinggal ${gb(after)}, jadi video dan backup bisa gagal disimpan. Hapus file besar di VPS server.` });
      }
    } catch (error) {
      items.push({ id: 'server-disk', label: 'Ruang disk server', state: 'failed', note: 'Ruang disk server tidak terbaca (' + (error instanceof Error ? error.message : String(error)).slice(0, 80) + ').' });
    }
  }
  const at = new Date(now).toISOString();
  for (const item of items) if (item.state === 'repaired' || item.state === 'adapted') events = [...events.filter(old => old.id !== item.id), { ...item, at }];
  events = events.filter(event => now - Date.parse(event.at) <= 24 * 3600_000);
  last = { machine: 'server', at, items, events };
  return last;
}
export const serverMaintenanceReport = () => last;
