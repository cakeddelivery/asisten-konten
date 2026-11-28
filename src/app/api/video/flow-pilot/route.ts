import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { after } from 'next/server';
import { accessMode, authorized, denied, privateHeaders } from '@/lib/private-access';
import { maxTikTokVideoBytes } from '@/lib/tiktok-video';
import { GET as readWorkspace } from '@/app/dashboard/workspace-data/route';

const run = promisify(execFile);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const timeoutMs = 240_000;
export const maxDuration = 260;

type Job = { project: string; status: 'running' | 'done' | 'failed' | 'interrupted'; started: number };

function database() {
  const db = new DatabaseSync(process.env.ASKO_DB_PATH!);
  try {
    db.exec(`PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS flow_pilot_job (
        draft TEXT PRIMARY KEY, project TEXT NOT NULL, status TEXT NOT NULL, started INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS flow_pilot_active ON flow_pilot_job(status) WHERE status='running';`);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function readJob(db: DatabaseSync, draft: string) {
  db.prepare("UPDATE flow_pilot_job SET status='interrupted' WHERE status='running' AND started < ?")
    .run(Date.now() - timeoutMs - 15_000);
  return db.prepare('SELECT project,status,started FROM flow_pilot_job WHERE draft=?').get(draft) as Job | undefined;
}

function context(request: Request) {
  const pilot = process.env.ASKO_FLOW_PILOT_DIR;
  if (accessMode() !== 'private' || !pilot || !isAbsolute(pilot)) return denied(503);
  if (!authorized(request.headers.get('authorization'))) return denied(401);
  const query = new URL(request.url).searchParams;
  const draft = query.get('draft');
  if (!draft || !uuid.test(draft)) return new Response(null, { status: 400, headers: privateHeaders });
  return { pilot, draft, download: query.get('download') === '1' };
}

async function output(pilot: string, project: string) {
  const bytes = await readFile(join(pilot, 'asko-output', project, 'scene-01.mp4'));
  if (!bytes.length || bytes.length > maxTikTokVideoBytes) throw new Error('Invalid output size');
  return bytes;
}

export async function GET(request: Request) {
  const setup = context(request);
  if (setup instanceof Response) return setup;
  try {
    const db = database();
    let job;
    try { job = readJob(db, setup.draft); } finally { db.close(); }
    if (!setup.download) return Response.json({ status: job?.status ?? 'idle' }, { headers: privateHeaders });
    if (job?.status !== 'done') return new Response(null, { status: 409, headers: privateHeaders });
    return new Response(new Uint8Array(await output(setup.pilot, job.project)), {
      headers: { ...privateHeaders, 'Content-Type': 'video/mp4' },
    });
  } catch {
    return new Response(null, { status: 503, headers: privateHeaders });
  }
}

export async function POST(request: Request) {
  const setup = context(request);
  if (setup instanceof Response) return setup;
  if (request.headers.get('origin') !== process.env.ASKO_PRIVATE_ORIGIN) return new Response(null, {status: 403});

  const snapshot = await readWorkspace(request);
  if (!snapshot.ok) return snapshot;
  const { data } = await snapshot.json();
  if (!data.drafts.some((draft: {id: string}) => draft.id === setup.draft)) {
    return new Response(null, {status: 404, headers: privateHeaders});
  }

  const project = 'AsKO-Rani-' + randomUUID();
  try {
    const db = database();
    try {
      const existing = readJob(db, setup.draft);
      if (existing) return Response.json({ status: existing.status }, { headers: privateHeaders });
      const claim = db.prepare("INSERT OR IGNORE INTO flow_pilot_job VALUES (?,?,'running',?)")
        .run(setup.draft, project, Date.now());
      if (!claim.changes) {
        const concurrent = readJob(db, setup.draft);
        return concurrent ? Response.json({ status: concurrent.status }, { headers: privateHeaders })
          : new Response(null, { status: 429, headers: privateHeaders });
      }
    } finally { db.close(); }
  } catch {
    return new Response(null, { status: 503, headers: privateHeaders });
  }

  after(async () => {
    let status = 'failed';
    try {
      await run(process.execPath, [join(process.cwd(), 'scripts', 'flow-rani-pilot.mjs'),
        setup.pilot, join(setup.pilot, 'asko-output'), project], { timeout: timeoutMs, windowsHide: true });
      await output(setup.pilot, project);
      status = 'done';
    } finally {
      const db = database();
      try {
        db.prepare("UPDATE flow_pilot_job SET status=? WHERE draft=? AND project=? AND status='running'")
          .run(status, setup.draft, project);
      } finally { db.close(); }
    }
  });
  return Response.json({ status: 'running' }, { status: 202, headers: privateHeaders });
}
