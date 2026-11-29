import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { gzipSync } from 'node:zlib';

// The connector's own files as a .tar.gz, so the Windows installer can fetch them from the Asiko server with the
// tools every Windows 10/11 PC has (PowerShell and tar.exe), without git or a copy of the repository.
const SKIP = /(\.log|\.tgz|\.bak)$/i;
const MAX_FILE = 5_000_000;

export function connectorFiles(root: string) {
  const files: { path: string; bytes: Buffer }[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      if (name === 'node_modules' || name.startsWith('.')) continue;
      const full = join(dir, name);
      const info = statSync(full);
      if (info.isDirectory()) walk(full);
      else if (info.isFile() && !SKIP.test(name) && info.size <= MAX_FILE) files.push({ path: relative(root, full).split(sep).join('/'), bytes: readFileSync(full) });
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
