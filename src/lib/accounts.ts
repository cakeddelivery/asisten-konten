import { createHash, createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { plans } from './plans';

// People who use Asiko. Everyone signs up with Google (a verified email), then fills in their identity:
// full name, an active WhatsApp number, a username and a password. After that they sign in with Google or with
// username + password. Super admins are the emails listed in ASIKO_SUPER_ADMIN_EMAILS; the role can only come
// from there, never from the dashboard.

export type Role = 'super_admin' | 'user';
export type PlanId = 'FREE' | 'BASIC' | 'PRO' | 'BUSINESS';
export type PlanSource = 'free' | 'paid' | 'gift';
export type Account = {
  id: string; email: string; googleSub: string | null; username: string | null; fullName: string | null;
  whatsapp: string | null; role: Role; plan: PlanId; planSource: PlanSource; planUntil: number | null;
  status: 'active' | 'suspended'; hasPassword: boolean; createdAt: number; lastLoginAt: number | null; sessionVersion: number;
};
// The owner who signs in with ASKO_PRIVATE_PASSWORD (kept so the site can never lock its owner out).
export const OWNER_ID = 'owner';

const planIds: PlanId[] = ['FREE', 'BASIC', 'PRO', 'BUSINESS'];

export function accountsDb() {
  const path = process.env.ASKO_DB_PATH;
  if (!path || !isAbsolute(path)) throw Error('Absolute database path required');
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS app_user(id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, google_sub TEXT UNIQUE,
        username TEXT UNIQUE COLLATE NOCASE, full_name TEXT, whatsapp TEXT, password_hash TEXT,
        role TEXT NOT NULL DEFAULT 'user', plan TEXT NOT NULL DEFAULT 'FREE', plan_source TEXT NOT NULL DEFAULT 'free',
        plan_until INTEGER, status TEXT NOT NULL DEFAULT 'active', session_version INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL, last_login_at INTEGER);
      CREATE TABLE IF NOT EXISTS user_workspace(user_id TEXT PRIMARY KEY, version INTEGER NOT NULL, payload BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS ledger(id TEXT PRIMARY KEY, day TEXT NOT NULL, kind TEXT NOT NULL, category TEXT NOT NULL,
        amount INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '', user_id TEXT, created_at INTEGER NOT NULL);`);
    return db;
  } catch (error) { db.close(); throw error; }
}
export function withDb<T>(work: (db: DatabaseSync) => T) {
  const db = accountsDb();
  try { return work(db); } finally { db.close(); }
}

type Row = Record<string, unknown>;
function toAccount(row: Row): Account {
  return {
    id: String(row.id), email: String(row.email), googleSub: (row.google_sub as string) ?? null,
    username: (row.username as string) ?? null, fullName: (row.full_name as string) ?? null, whatsapp: (row.whatsapp as string) ?? null,
    role: row.role === 'super_admin' ? 'super_admin' : 'user', plan: planIds.includes(row.plan as PlanId) ? row.plan as PlanId : 'FREE',
    planSource: row.plan_source === 'paid' || row.plan_source === 'gift' ? row.plan_source : 'free',
    planUntil: row.plan_until == null ? null : Number(row.plan_until), status: row.status === 'suspended' ? 'suspended' : 'active',
    hasPassword: !!row.password_hash, createdAt: Number(row.created_at), lastLoginAt: row.last_login_at == null ? null : Number(row.last_login_at),
    sessionVersion: Number(row.session_version),
  };
}

export function superAdminEmails() {
  return (process.env.ASIKO_SUPER_ADMIN_EMAILS ?? '').split(',').map(value => value.trim().toLowerCase()).filter(Boolean);
}
export const isSuperAdminEmail = (email: string) => superAdminEmails().includes(email.trim().toLowerCase());

// The plan that applies now: super admins always have Business; a plan given for a while falls back to Free after it.
export function effectivePlan(account: Pick<Account, 'role' | 'plan' | 'planUntil'>, now = Date.now()): PlanId {
  if (account.role === 'super_admin') return 'BUSINESS';
  if (account.planUntil != null && account.planUntil <= now) return 'FREE';
  return account.plan;
}
export const planFor = (id: PlanId) => plans.find(plan => plan.id === id) ?? plans[0];
// Profile is complete when every identity field is filled in; until then the dashboard sends them to /daftar.
export const profileComplete = (account: Account) => account.id === OWNER_ID ||
  !!(account.fullName && account.whatsapp && account.username && account.hasPassword);

export function ownerAccount(): Account {
  return { id: OWNER_ID, email: '', googleSub: null, username: 'owner', fullName: 'Pemilik Asiko', whatsapp: null, role: 'super_admin',
    plan: 'BUSINESS', planSource: 'free', planUntil: null, status: 'active', hasPassword: true, createdAt: 0, lastLoginAt: null, sessionVersion: 1 };
}

export function getAccount(id: string) {
  if (id === OWNER_ID) return ownerAccount();
  const row = withDb(db => db.prepare('SELECT * FROM app_user WHERE id=?').get(id) as Row | undefined);
  return row ? toAccount(row) : undefined;
}
export function listAccounts() {
  return withDb(db => (db.prepare('SELECT * FROM app_user ORDER BY created_at DESC LIMIT 2000').all() as Row[]).map(toAccount));
}

// ---- Identity fields ----
export function normalizeWhatsapp(value: string) {
  let digits = value.replace(/[\s().-]/g, '');
  if (digits.startsWith('+')) digits = digits.slice(1);
  if (digits.startsWith('0')) digits = '62' + digits.slice(1);
  return /^62[1-9]\d{7,12}$/.test(digits) ? digits : undefined;
}
export const usernamePattern = /^[a-z0-9](?:[a-z0-9._]{1,28})[a-z0-9]$/;
export function validUsername(value: string) { return usernamePattern.test(value) && !/[._]{2}/.test(value); }
// At least 8 characters with letters and digits ("alfanumerik"); symbols are allowed too.
export function validPassword(value: string) { return value.length >= 8 && value.length <= 128 && /[A-Za-z]/.test(value) && /\d/.test(value); }

// A free username made from the email's name part, e.g. "edy.katif" from edy.katif@gmail.com.
export function suggestUsername(email: string, taken: (name: string) => boolean = name => usernameTaken(name)) {
  let base = email.split('@')[0].toLowerCase().replace(/[^a-z0-9._]/g, '').replace(/[._]{2,}/g, '.').replace(/^[._]+|[._]+$/g, '').slice(0, 24);
  if (base.length < 3) base = (base + 'asiko').slice(0, 8);
  if (!taken(base)) return base;
  for (let n = 2; n < 1000; n++) if (!taken(base + n)) return base + n;
  return base + randomBytes(3).toString('hex');
}
export function usernameTaken(name: string, exceptId?: string) {
  if (name.toLowerCase() === 'owner') return true;
  return withDb(db => !!db.prepare('SELECT 1 FROM app_user WHERE username=? COLLATE NOCASE AND id<>?').get(name, exceptId ?? ''));
}

// ---- Passwords (scrypt) ----
export function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('base64url')}$${scryptSync(password, salt, 32).toString('base64url')}`;
}
export function passwordMatches(password: string, stored: string | null | undefined) {
  const [scheme, salt, hash] = (stored ?? '').split('$');
  // A missing hash still costs one scrypt run, so timing does not tell which usernames exist.
  const expected = scheme === 'scrypt' && hash ? Buffer.from(hash, 'base64url') : Buffer.alloc(32);
  const actual = scryptSync(password, salt ? Buffer.from(salt, 'base64url') : Buffer.alloc(16), 32);
  return scheme === 'scrypt' && expected.length === 32 && timingSafeEqual(expected, actual);
}

// ---- Sign-in ----
export function signInWithGoogle(profile: { sub: string; email: string; name?: string }, now = Date.now()) {
  const email = profile.email.trim().toLowerCase();
  const role: Role = isSuperAdminEmail(email) ? 'super_admin' : 'user';
  return withDb(db => {
    const existing = (db.prepare('SELECT * FROM app_user WHERE google_sub=?').get(profile.sub) ??
      db.prepare('SELECT * FROM app_user WHERE email=?').get(email)) as Row | undefined;
    if (existing) {
      db.prepare('UPDATE app_user SET google_sub=?, email=?, role=?, last_login_at=? WHERE id=?').run(profile.sub, email, role, now, String(existing.id));
      return { account: toAccount({ ...existing, google_sub: profile.sub, email, role, last_login_at: now }), created: false, name: profile.name };
    }
    const id = randomUUID();
    db.prepare(`INSERT INTO app_user(id,email,google_sub,full_name,role,created_at,last_login_at) VALUES(?,?,?,?,?,?,?)`)
      .run(id, email, profile.sub, profile.name?.trim().slice(0, 120) || null, role, now, now);
    return { account: toAccount(db.prepare('SELECT * FROM app_user WHERE id=?').get(id) as Row), created: true, name: profile.name };
  });
}
// Username or email + password. Returns the account only when the password is right and the account is active.
export function signInWithPassword(login: string, password: string, now = Date.now()) {
  const key = login.trim().toLowerCase();
  if (!key || key.length > 254 || password.length > 128) return undefined;
  return withDb(db => {
    const row = db.prepare('SELECT * FROM app_user WHERE username=? COLLATE NOCASE OR email=?').get(key, key) as Row | undefined;
    if (!passwordMatches(password, row?.password_hash as string | undefined) || !row) return undefined;
    const role: Role = isSuperAdminEmail(String(row.email)) ? 'super_admin' : 'user';
    db.prepare('UPDATE app_user SET last_login_at=?, role=? WHERE id=?').run(now, role, String(row.id));
    return toAccount({ ...row, role, last_login_at: now });
  });
}

export type IdentityInput = { fullName: string; whatsapp: string; username: string; password?: string };
// Saves the identity form. Returns a short error code for the form, or undefined when saved.
export function saveIdentity(id: string, input: IdentityInput) {
  const fullName = input.fullName.trim().replace(/\s+/g, ' ');
  const whatsapp = normalizeWhatsapp(input.whatsapp);
  const username = input.username.trim().toLowerCase();
  const account = getAccount(id);
  if (!account || id === OWNER_ID) return 'account';
  if (fullName.length < 3 || fullName.length > 120) return 'name';
  if (!whatsapp) return 'whatsapp';
  if (!validUsername(username)) return 'username';
  if (usernameTaken(username, id)) return 'username_taken';
  if (input.password ? !validPassword(input.password) : !account.hasPassword) return 'password';
  withDb(db => {
    if (input.password) {
      // A new password signs out every other browser: the session version changes.
      db.prepare('UPDATE app_user SET full_name=?, whatsapp=?, username=?, password_hash=?, session_version=session_version+1 WHERE id=?')
        .run(fullName, whatsapp, username, hashPassword(input.password), id);
    } else db.prepare('UPDATE app_user SET full_name=?, whatsapp=?, username=? WHERE id=?').run(fullName, whatsapp, username, id);
  });
  return undefined;
}

// ---- Admin actions ----
export function setAccountStatus(id: string, status: 'active' | 'suspended') {
  return withDb(db => db.prepare("UPDATE app_user SET status=?, session_version=session_version+(CASE WHEN ?='suspended' THEN 1 ELSE 0 END) WHERE id=? AND role<>'super_admin'")
    .run(status, status, id).changes === 1);
}
export function setAccountPlanIn(db: DatabaseSync, id: string, plan: PlanId, source: PlanSource, until: number | null) {
  return db.prepare("UPDATE app_user SET plan=?, plan_source=?, plan_until=? WHERE id=? AND role<>'super_admin'")
    .run(plan, plan === 'FREE' ? 'free' : source, plan === 'FREE' ? null : until, id).changes === 1;
}
export function setAccountPlan(id: string, plan: PlanId, source: PlanSource, until: number | null) {
  return withDb(db => setAccountPlanIn(db, id, plan, source, until));
}

// ---- Sessions: a signed cookie "<user id>.<session version>.<expires>.<signature>" ----
export const USER_COOKIE = 'asiko_user';
export const USER_SESSION_SECONDS = 30 * 24 * 3600;
function sessionKey() {
  const storage = process.env.ASKO_STORAGE_KEY;
  return storage ? createHash('sha256').update(`asiko-user-session\0${storage}`).digest() : undefined;
}
const sign = (payload: string, key: Buffer) => createHmac('sha256', key).update(payload).digest('base64url');
export function createUserSession(account: Pick<Account, 'id' | 'sessionVersion'>, now = Date.now()) {
  const key = sessionKey();
  if (!key) return undefined;
  const payload = `${account.id}.${account.sessionVersion}.${Math.floor(now / 1000) + USER_SESSION_SECONDS}`;
  return `${payload}.${sign(payload, key)}`;
}
// Checks the signature and expiry only (no database), for the proxy in front of /dashboard.
export function parseUserSession(value: string | undefined | null, now = Date.now()) {
  const key = sessionKey();
  if (!key || !value || value.length > 300) return undefined;
  const parts = value.split('.');
  if (parts.length !== 4) return undefined;
  const [id, version, expires, signature] = parts;
  const expected = Buffer.from(sign(`${id}.${version}.${expires}`, key)), actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return undefined;
  if (!/^[0-9a-f-]{36}$/.test(id) || !Number.isSafeInteger(Number(version)) || Number(expires) * 1000 <= now) return undefined;
  return { id, version: Number(version) };
}
// The signed-in, active account behind a session cookie, or undefined.
export function accountFromSession(value: string | undefined | null) {
  const session = parseUserSession(value);
  if (!session) return undefined;
  try {
    const account = getAccount(session.id);
    if (!account || account.status !== 'active' || account.sessionVersion !== session.version) return undefined;
    return account;
  } catch { return undefined; }
}
