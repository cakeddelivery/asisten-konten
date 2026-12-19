import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { connectorFiles, connectorRelease, connectorVersion } from './connector-bundle';
import { CONNECTOR_BRIEF_VERSION } from './connector-brief';
import type { WebVersionInfo } from './version-info';

// The running web build's identity for the "Versi & pembaruan" panel, so
// the owner can verify a deploy landed (HEAD + connector release) from
// the dashboard itself instead of a terminal screenshot. The commit comes
// from an env var when the deploy sets one, else from the git checkout
// the service runs in (~/asiko-deploy/.git). Unknown stays unknown: a
// missing .git must never be dressed up as a known commit.

const COMMIT_RE = /^[0-9a-f]{7,40}$/i;

export function commitFromEnv(env: Record<string, string | undefined>): string | null {
  for (const key of ['ASIKO_WEB_COMMIT', 'GIT_COMMIT', 'SOURCE_COMMIT', 'COMMIT_SHA']) {
    const value = env[key]?.trim();
    if (value && COMMIT_RE.test(value)) return value.slice(0, 7).toLowerCase();
  }
  return null;
}

/** Resolve .git/HEAD (detached sha, branch ref, or packed-refs). */
export function commitFromGitDir(read: (path: string) => string | null): string | null {
  const head = read('.git/HEAD')?.trim();
  if (!head) return null;
  if (COMMIT_RE.test(head)) return head.slice(0, 7).toLowerCase();
  const ref = head.replace(/^ref:\s*/, '');
  if (!ref.startsWith('refs/')) return null;
  const loose = read(`.git/${ref}`)?.trim();
  if (loose && COMMIT_RE.test(loose)) return loose.slice(0, 7).toLowerCase();
  const packed = read('.git/packed-refs');
  if (packed) {
    for (const line of packed.split('\n')) {
      const [sha, name] = line.trim().split(/\s+/);
      if (name === ref && sha && COMMIT_RE.test(sha)) return sha.slice(0, 7).toLowerCase();
    }
  }
  return null;
}

export function webVersionInfo(cwd = process.cwd()): WebVersionInfo {
  let release: number | null = null;
  let hash: string | null = null;
  try {
    const files = connectorFiles(join(cwd, 'connector'));
    release = connectorRelease(files) || null;
    hash = connectorVersion(files);
  } catch { /* bundle unreadable: release/hash stay unknown, brief still known */ }
  const envCommit = commitFromEnv(process.env);
  const gitCommit = envCommit ? null : commitFromGitDir(path => {
    try { return readFileSync(join(cwd, path), 'utf8'); } catch { return null; }
  });
  return {
    commit: envCommit ?? gitCommit,
    commitSource: envCommit ? 'env' : gitCommit ? 'git' : 'unknown',
    connectorRelease: release,
    briefVersion: CONNECTOR_BRIEF_VERSION,
    bundleHash: hash,
  };
}
