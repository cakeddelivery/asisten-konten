import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { accountsDb, type Account } from './accounts';
import { initialWorkspace, parseWorkspacePayload, workspaceSchema, type WorkspaceData } from './workspace-data';
import { activeProfileId } from './profiles';

// Super admins (and the owner) work in the original workspace, the one production reads. Every other account has
// its own row in user_workspace.
type MigrationDb = {
  exec(sql: string): void;
  prepare(sql: string): { all(...args: unknown[]): unknown[] };
};

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Adds a column only when it is missing, safe under concurrent migration:
 * two server processes starting together both see the column absent, one
 * ALTER wins and the loser gets SQLite "duplicate column name" — that is
 * success, not a 500 (review PR #59, Sedang 9). Any other error still
 * throws. Table/column identifiers are validated because they cannot be
 * bound parameters in DDL.
 */
export function addColumnIfMissing(db: MigrationDb, table: string, columnDefinition: string): boolean {
  const column = columnDefinition.trim().split(/\s+/)[0];
  if (!IDENTIFIER.test(table) || !IDENTIFIER.test(column)
    || /;|--/.test(columnDefinition)) {
    throw new Error('invalid_migration_identifier');
  }
  const present = new Set(
    (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[])
      .map(item => item.name));
  if (present.has(column)) return false;
  try {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${columnDefinition}`);
    return true;
  } catch (error) {
    if (/duplicate column/i.test(String((error as Error)?.message ?? error))) return false;
    throw error;
  }
}

/**
 * Creates the workspace tables when missing. CREATE TABLE IF NOT EXISTS is
 * already race-tolerant with busy_timeout, but a concurrent creator can
 * still surface "table already exists" on some SQLite builds; that, like
 * duplicate-column, is the desired end state, not a failure.
 */
export function ensureWorkspaceTables(db: MigrationDb) {
  try {
    db.exec(`PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS workspace (id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, payload BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS user_workspace(user_id TEXT PRIMARY KEY, version INTEGER NOT NULL, payload BLOB NOT NULL)`);
  } catch (error) {
    if (!/already exists/i.test(String((error as Error)?.message ?? error))) throw error;
  }
}

export function database() {
  const db = accountsDb();
  try {
    ensureWorkspaceTables(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
export const shared = (account: Account) => account.role === 'super_admin';
export function readRow(db: ReturnType<typeof database>, account: Account) {
  return (shared(account)
    ? db.prepare('SELECT version, payload FROM workspace WHERE id=1').get()
    : db.prepare('SELECT version, payload FROM user_workspace WHERE user_id=?').get(account.id)) as {version:number;payload:Uint8Array} | undefined;
}
export function startingWorkspace(account: Account) {
  return shared(account) ? initialWorkspace : {...initialWorkspace, profile:{...initialWorkspace.profile, name:(account.fullName ?? account.username ?? 'Toko saya').slice(0,80)}};
}

export function writePayload(value: unknown) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm',Buffer.from(process.env.ASKO_STORAGE_KEY!,'hex'),iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(value),'utf8'),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),body]);
}

export function readPayload(payload: Uint8Array) {
  const bytes = Buffer.from(payload);
  const decipher = createDecipheriv('aes-256-gcm',Buffer.from(process.env.ASKO_STORAGE_KEY!,'hex'),bytes.subarray(0,12));
  decipher.setAuthTag(bytes.subarray(12,28));
  // Tolerant across versions: a payload whose slot metadata this build
  // cannot parse (downgrade) still loads its core workspace.
  return parseWorkspacePayload(JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]).toString('utf8')));
}

// Reads and changes the stored workspace in one step (optimistic: fails when someone saved in between).
export function updateWorkspace(account: Account, change: (data: WorkspaceData) => WorkspaceData | string) {
  const db = database();
  try {
    const row = readRow(db, account);
    const current = row ? readPayload(row.payload) : startingWorkspace(account);
    const next = change(current);
    if (typeof next === 'string') return next;
    const parsed = workspaceSchema.safeParse(next);
    if (!parsed.success) return 'invalid';
    const payload = writePayload(parsed.data);
    const version = row?.version ?? 0;
    const update = shared(account)
      ? version === 0 ? db.prepare('INSERT INTO workspace VALUES (1,1,?) ON CONFLICT(id) DO NOTHING').run(payload)
        : db.prepare('UPDATE workspace SET version=version+1, payload=? WHERE id=1 AND version=?').run(payload, version)
      : version === 0 ? db.prepare('INSERT INTO user_workspace VALUES (?,1,?) ON CONFLICT(user_id) DO NOTHING').run(account.id, payload)
        : db.prepare('UPDATE user_workspace SET version=version+1, payload=? WHERE user_id=? AND version=?').run(payload, account.id, version);
    return update.changes === 1 ? { version: version + 1, data: parsed.data } : 'conflict';
  } finally { db.close(); }
}

// The business profile the account has open now ("main" before any profile existed).
export function openProfileOf(account: Account) {
  const db = database();
  try { const row = readRow(db, account); return row ? activeProfileId(readPayload(row.payload)) : 'main'; }
  catch { return 'main'; }
  finally { db.close(); }
}
