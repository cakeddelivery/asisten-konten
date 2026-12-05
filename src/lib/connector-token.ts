import { createHash, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { withDb } from './accounts';
import { authorizedHeaders } from './private-access';

// A connector on someone's PC signs in with its own token, made when the installer is downloaded from the dashboard,
// so the owner's password never has to be typed or stored on the PC. Only a hash of the token is kept here.
export const CONNECTOR_TOKEN_PREFIX = 'asikoc_';
// A token a connector signs in with stays valid while that machine keeps using it; making new installers never
// cancels it. Installers not run yet: only the newest few stay valid, for a week.
const UNUSED_KEEP = 5;
const UNUSED_MS = 7 * 24 * 3600_000;
const IDLE_MS = 90 * 24 * 3600_000;
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
function table(db: DatabaseSync) {
  db.exec('CREATE TABLE IF NOT EXISTS connector_token(hash TEXT PRIMARY KEY, created_at INTEGER NOT NULL, used_at INTEGER)');
}

export function mintConnectorToken(now = Date.now()) {
  const token = CONNECTOR_TOKEN_PREFIX + randomBytes(24).toString('base64url');
  withDb(db => {
    table(db);
    db.prepare('INSERT INTO connector_token(hash, created_at) VALUES(?, ?)').run(hash(token), now);
    // Old downloads that were never run stop working by themselves, and so does a machine silent for 90 days.
    db.prepare(`DELETE FROM connector_token WHERE (used_at IS NOT NULL AND used_at < ?) OR (used_at IS NULL AND (created_at < ?
      OR hash NOT IN (SELECT hash FROM connector_token WHERE used_at IS NULL ORDER BY created_at DESC LIMIT ?)))`).run(now - IDLE_MS, now - UNUSED_MS, UNUSED_KEEP);
  });
  return token;
}

export function connectorTokenValid(header: string | null, now = Date.now()) {
  if (!header || header.length > 200 || !header.startsWith('Bearer ' + CONNECTOR_TOKEN_PREFIX)) return false;
  const value = hash(header.slice('Bearer '.length));
  return withDb(db => { table(db); return db.prepare('UPDATE connector_token SET used_at=? WHERE hash=?').run(now, value).changes === 1; });
}

// The connector's routes: the owner or a super admin (password or session), or a connector token.
export function connectorAuthorized(headers: Headers) {
  return authorizedHeaders(headers) || connectorTokenValid(headers.get('authorization'));
}
