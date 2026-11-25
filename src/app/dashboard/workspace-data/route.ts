import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { accessMode, authorized, denied, privateHeaders } from '@/lib/private-access';
import { initialWorkspace, workspaceSchema } from '@/lib/workspace-data';

const maxBytes = 1_500_000;
const envelope = z.strictObject({version:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER-1), data:workspaceSchema});
const reply = (data: unknown, status=200) => Response.json(data,{status,headers:privateHeaders});

function database() {
  const path = process.env.ASKO_DB_PATH!;
  if (!isAbsolute(path)) throw Error('Absolute database path required');
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS workspace (id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, payload BLOB NOT NULL)');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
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
  if (mode === 'demo') return reply(null,404);
  if (mode === 'unavailable') return denied(503);
  if (!authorized(request.headers.get('authorization'))) return denied(401);
}

export async function GET(request: Request) {
  const rejection = gate(request);
  if (rejection) return rejection;
  try {
    const db = database();
    try {
      const row = db.prepare('SELECT version, payload FROM workspace WHERE id=1').get();
      return reply(row ? {version:row.version,data:readPayload(row.payload as Uint8Array)} : {version:0,data:initialWorkspace});
    } finally { db.close(); }
  } catch { return reply(null,503); }
}

export async function PUT(request: Request) {
  const rejection = gate(request);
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
      const payload = writePayload(data);
      const update = version === 0
        ? db.prepare('INSERT INTO workspace VALUES (1,1,?) ON CONFLICT(id) DO NOTHING').run(payload)
        : db.prepare('UPDATE workspace SET version=version+1, payload=? WHERE id=1 AND version=?').run(payload,version);
      return update.changes === 1 ? reply({version:version+1,data}) : reply(null,409);
    } finally { db.close(); }
  } catch { return reply(null,503); }
}
