import { createHash, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { withDb } from './accounts';
import { authorizedHeaders } from './private-access';

// A connector on someone's PC signs in with its own token, made when the installer is downloaded from the dashboard,
// so the owner's password never has to be typed or stored on the PC. Only a hash of the token is kept here.
export const CONNECTOR_TOKEN_PREFIX = 'asikoc_';
const KEEP = 5;
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
function table(db: DatabaseSync) {
  db.exec('CREATE TABLE IF NOT EXISTS connector_token(hash TEXT PRIMARY KEY, created_at INTEGER NOT NULL, used_at INTEGER)');
}

export function mintConnectorToken(now = Date.now()) {
  const token = CONNECTOR_TOKEN_PREFIX + randomBytes(24).toString('base64url');
  withDb(db => {
    table(db);
    db.prepare('INSERT INTO connector_token(hash, created_at) VALUES(?, ?)').run(hash(token), now);
    // Only the newest few installers stay valid, so old downloads stop working by themselves.
    db.prepare('DELETE FROM connector_token WHERE hash NOT IN (SELECT hash FROM connector_token ORDER BY created_at DESC LIMIT ?)').run(KEEP);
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
