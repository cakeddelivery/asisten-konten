import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { accessMode, currentAccount, denied, privateHeaders } from '@/lib/private-access';
import { accountsDb, effectivePlan, planFor, type Account } from '@/lib/accounts';
import { initialWorkspace, workspaceSchema } from '@/lib/workspace-data';

const maxBytes = 1_500_000;
const envelope = z.strictObject({version:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER-1), data:workspaceSchema});
const reply = (data: unknown, status=200) => Response.json(data,{status,headers:privateHeaders});

// Super admins (and the owner) work in the original workspace, the one production reads. Every other account has
// its own row in user_workspace.
function database() {
  const db = accountsDb();
  try {
    db.exec('CREATE TABLE IF NOT EXISTS workspace (id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, payload BLOB NOT NULL)');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
const shared = (account: Account) => account.role === 'super_admin';
function readRow(db: ReturnType<typeof database>, account: Account) {
  return (shared(account)
    ? db.prepare('SELECT version, payload FROM workspace WHERE id=1').get()
    : db.prepare('SELECT version, payload FROM user_workspace WHERE user_id=?').get(account.id)) as {version:number;payload:Uint8Array} | undefined;
}
function startingWorkspace(account: Account) {
  return shared(account) ? initialWorkspace : {...initialWorkspace, profile:{...initialWorkspace.profile, name:(account.fullName ?? account.username ?? 'Toko saya').slice(0,80)}};
}

function writePayload(value: unknown) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm',Buffer.from(process.env.ASKO_STORAGE_KEY!,'hex'),iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(value),'utf8'),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),body]);
}

function readPayload(payload: Uint8Array) {
  const bytes = Buffer.from(payload);
  const decipher = createDecipheriv('aes-256-gcm',Buffer.from(process.env.ASKO_STORAGE_KEY!,'hex'),bytes.subarray(0,12));
  decipher.setAuthTag(bytes.subarray(12,28));
  return workspaceSchema.parse(JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]).toString('utf8')));
}

function gate(request: Request) {
  const mode = accessMode();
  if (mode === 'demo') return {rejection: reply(null,404)};
  if (mode === 'unavailable') return {rejection: denied(503)};
  const account = currentAccount(request.headers);
  if (!account) return {rejection: denied(401)};
  return {account};
}

export async function GET(request: Request) {
  const {rejection, account} = gate(request);
  if (rejection) return rejection;
  try {
    const db = database();
    try {
      const row = readRow(db, account);
      return reply(row ? {version:row.version,data:readPayload(row.payload)} : {version:0,data:startingWorkspace(account)});
    } finally { db.close(); }
  } catch { return reply(null,503); }
}

export async function PUT(request: Request) {
  const {rejection, account} = gate(request);
  if (rejection) return rejection;
  if (request.headers.get('origin') !== process.env.ASKO_PRIVATE_ORIGIN) return reply(null,403);
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') return reply(null,415);
  if (!request.body || Number(request.headers.get('content-length')) > maxBytes) return reply(null,413);
  let input: unknown;
  try {
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return reply(null,413);
      }
      chunks.push(value);
    }
    input = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
  } catch { return reply(null,400); }
  const result = envelope.safeParse(input);
  if (!result.success) return reply(null,422);
  const {version,data} = result.data;
  try {
    const db = database();
    try {
      // The plan's video quota: a workspace may keep what it already has, but not grow past the quota.
      const quota = planFor(effectivePlan(account)).videos;
      if (data.drafts.length > quota) {
        const row = readRow(db, account);
        const before = row ? readPayload(row.payload).drafts.length : 0;
        if (data.drafts.length > before) return reply({code:'quota',quota},422);
      }
      const payload = writePayload(data);
      const update = shared(account)
        ? version === 0
          ? db.prepare('INSERT INTO workspace VALUES (1,1,?) ON CONFLICT(id) DO NOTHING').run(payload)
          : db.prepare('UPDATE workspace SET version=version+1, payload=? WHERE id=1 AND version=?').run(payload,version)
        : version === 0
          ? db.prepare('INSERT INTO user_workspace VALUES (?,1,?) ON CONFLICT(user_id) DO NOTHING').run(account.id,payload)
          : db.prepare('UPDATE user_workspace SET version=version+1, payload=? WHERE user_id=? AND version=?').run(payload,account.id,version);
      return update.changes === 1 ? reply({version:version+1,data}) : reply(null,409);
    } finally { db.close(); }
  } catch { return reply(null,503); }
}
