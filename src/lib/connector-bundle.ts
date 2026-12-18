import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { gzipSync } from 'node:zlib';

// The connector's own files as a .tar.gz, so the Windows installer can fetch them from the Asiko server with the
// tools every Windows 10/11 PC has (PowerShell and tar.exe), without git or a copy of the repository.
// Allowlist, not denylist: a stray worker.json/profiles.json (connector
// token, profile metadata) in a colocated connector folder must never ride
// along in a bundle any connector token can download.
const ALLOWED = /(\.mjs|\.mts|\.js|\.md|\.ps1)$/i;
const ALLOWED_NAMES = new Set(['VERSION', 'package.json']);
const MAX_FILE = 5_000_000;

export function connectorFiles(root: string) {
  const files: { path: string; bytes: Buffer }[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      if (name === 'node_modules' || name.startsWith('.')) continue;
      const full = join(dir, name);
      const info = statSync(full);
      if (info.isDirectory()) walk(full);
      else if (info.isFile() && (ALLOWED.test(name) || ALLOWED_NAMES.has(name)) && info.size <= MAX_FILE) files.push({ path: relative(root, full).split(sep).join('/'), bytes: readFileSync(full) });
    }
  };
  walk(root);
  return files;
}

function header(path: string, size: number, type: '0' | '5', mtime: number) {
  const block = Buffer.alloc(512);
  const field = (value: string, offset: number, length: number) => block.write(value, offset, length, 'utf8');
  const octal = (value: number, length: number) => value.toString(8).padStart(length - 1, '0') + '\0';
  if (Buffer.byteLength(path) > 100) throw new Error('path too long for tar: ' + path);
  field(path, 0, 100);
  field(octal(type === '5' ? 0o755 : 0o644, 8), 100, 8);
  field(octal(0, 8), 108, 8);
  field(octal(0, 8), 116, 8);
  field(octal(size, 12), 124, 12);
  field(octal(Math.floor(mtime / 1000), 12), 136, 12);
  field('        ', 148, 8);
  field(type, 156, 1);
  field('ustar\0', 257, 6);
  field('00', 263, 2);
  let sum = 0;
  for (const byte of block) sum += byte;
  field(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
  return block;
}

export function tarGz(files: { path: string; bytes: Buffer }[], now = Date.now()) {
  const parts: Buffer[] = [];
  const dirs = new Set<string>();
  for (const file of files) {
    const segments = file.path.split('/');
    for (let i = 1; i < segments.length; i++) {
      const dir = segments.slice(0, i).join('/') + '/';
      if (!dirs.has(dir)) { dirs.add(dir); parts.push(header(dir, 0, '5', now)); }
    }
    parts.push(header(file.path, file.bytes.length, '0', now), file.bytes);
    const pad = (512 - (file.bytes.length % 512)) % 512;
    if (pad) parts.push(Buffer.alloc(pad));
  }
  parts.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(parts));
}

// The bundle's version: a short hash of its files, line endings ignored (a Windows checkout has CRLF). The connector
// hashes its own folder the same way (connector/maintenance.mjs bundleVersion); it updates itself only when the
// server bundle's release (connectorRelease below) is newer than its own, never on hash difference alone.
export function connectorVersion(files: { path: string; bytes: Buffer }[]) {
  const hash = createHash('sha256');
  for (const file of files) {
    hash.update(file.path + '\0');
    hash.update(Buffer.from(file.bytes.toString('latin1').replace(/\r\n/g, '\n'), 'latin1'));
    hash.update('\0');
  }
  return hash.digest('hex').slice(0, 16);
}

/**
 * The connector release (monotonic integer in connector/VERSION, bumped on
 * every connector change), read from the bundle files. The hash above only
 * says "different"; the release says which side is newer, so a connector
 * installed manually ahead of the web deploy is never downgraded by the
 * old server's bundle. A bundle without VERSION is release 0. The bundle
 * route should answer { version, release } so the connector can compare
 * before downloading; selfUpdate also re-checks the downloaded bundle.
 */
export function connectorRelease(files: { path: string; bytes: Buffer }[]): number {
  const file = files.find(item => item.path === 'VERSION');
  const value = file ? Number(file.bytes.toString('utf8').trim()) : NaN;
  return Number.isInteger(value) && value > 0 ? value : 0;
}
