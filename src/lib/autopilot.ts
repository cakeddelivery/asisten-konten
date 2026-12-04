import { DatabaseSync } from 'node:sqlite';
import { isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import { aiCaption, aiCopywriterConfigured, aiVideoDirection, type Writer } from './ai-copywriter';
import { contentCaption } from './content-caption';
import { nextProduct } from './catalog';
import { personaCTAs } from './domain';
import { ADMIN_SPACE, browserMode, geminiConnected, geminiText, tryServerMode } from './gemini';
import { MAIN_PROFILE, profilesOf, type BusinessProfile } from './profiles';
import { readPayload, writePayload } from './workspace-store';
import { workspaceSchema, type WorkspaceData } from './workspace-data';

// Autopilot: every day each TikTok account whose production profile has `autopilot` on gets its videos made without
// anyone writing a brief. For every posting time of the account (today's that are still far enough ahead, and all
// of tomorrow's) a draft is created: the next product in the profile's rotation, a caption and spoken lines written
// by the AI (no price, an invitation to comment, hashtags that change from video to video), scheduled at that time.
// From there the existing pipeline takes over: the scheduler queues it, a connector renders it, it is posted.
// Drafts are made ahead (up to the end of tomorrow), so the owner can still change or delete one before it renders.

type Data = WorkspaceData;
type Draft = Data['drafts'][number];
type ProductionProfile = NonNullable<Data['productionProfiles']>[number];
type Product = NonNullable<Data['products']>[number];
type Brief = Draft['brief'];

// A video needs time to be rendered before it goes out: a slot closer than this is left for the next day.
export const AUTOPILOT_LEAD_MS = 3 * 3600_000;
// Drafts written per run. Each one costs two AI calls; the next run (minutes later) writes the rest.
export const AUTOPILOT_BATCH = 3;
// The most drafts a workspace may hold (the largest plan); Autopilot stops there rather than fail every save.
const MAX_DRAFTS = 400;

export type AutopilotSlot = { accountId: string; profile: BusinessProfile; product: Product; scheduledAt: string; production: ProductionProfile };
export type AutopilotProblem = 'no_business_profile' | 'no_products' | 'quota_full';

const ownerOf = (item: { profileId?: string }) => item.profileId ?? MAIN_PROFILE;
const wibDay = (instant: number) => new Date(instant + 7 * 3600_000).toISOString().slice(0, 10);

// The business profile that posts to this TikTok account: the one linked to it, or the only profile there is.
function businessProfileFor(data: Data, accountId: string) {
  const list = profilesOf(data);
  return list.find(item => item.tiktokAccountId === accountId) ?? (list.length === 1 ? list[0] : undefined);
}

// Which drafts Autopilot should create now. Pure: reads the workspace, changes nothing.
export function planAutopilot(data: Data, now = Date.now(), limit = AUTOPILOT_BATCH) {
  const slots: AutopilotSlot[] = [];
  const problems: Record<string, AutopilotProblem> = {};
  const taken = new Set(data.drafts.flatMap(item => item.scheduledAt ? [Math.floor(Date.parse(item.scheduledAt) / 60_000)] : []));
  let room = MAX_DRAFTS - data.drafts.length;
  const today = wibDay(now);
  const tomorrow = wibDay(now + 86_400_000);
  for (const production of data.productionProfiles ?? []) {
    if (!production.enabled || !production.autopilot) continue;
    const accountId = production.accountId;
    const profile = businessProfileFor(data, accountId);
    if (!profile) { problems[accountId] = 'no_business_profile'; continue; }
    const products = (data.products ?? []).filter(item => ownerOf(item) === profile.id && item.weight > 0 && item.persona === profile.persona);
    if (!products.length) { problems[accountId] = 'no_products'; continue; }
    const mine = data.drafts.filter(item => item.tiktokAccountId === accountId);
    const used = mine.flatMap(item => item.automatedAt && item.product ? [item.product.id] : []);
    const times = [...new Set(production.recommendedTimes)].sort().slice(0, production.videosPerDay);
    for (const day of [today, tomorrow]) {
      // Videos already planned for this account that day, by hand or by Autopilot, count toward its daily number.
      let planned = mine.filter(item => item.scheduledAt && wibDay(Date.parse(item.scheduledAt)) === day).length;
      for (const time of times) {
        if (planned >= production.videosPerDay || slots.length >= limit) break;
        const instant = Date.parse(`${day}T${time}:00+07:00`);
        const minute = Math.floor(instant / 60_000);
        if (instant < now + AUTOPILOT_LEAD_MS || taken.has(minute)) continue;
        if (room <= 0) { problems[accountId] = 'quota_full'; break; }
        const product = nextProduct(products, used) as Product | undefined;
        if (!product) break;
        slots.push({ accountId, profile, product, production, scheduledAt: new Date(instant).toISOString() });
        taken.add(minute); used.push(product.id); planned++; room--;
      }
    }
  }
  return { slots, problems };
}

// The brief Autopilot writes for a product, in the same shape as the one-click "Buat otomatis" in Produk.
export function autopilotBrief(slot: AutopilotSlot): Brief {
  const { product, profile, production } = slot;
  return {
    title: product.name.slice(0, 100), persona: product.persona, goal: ('Kenalkan ' + product.name).slice(0, 200),
    audience: ('Calon pelanggan ' + profile.name).slice(0, 200), tone: 'Ramah', duration: production.duration, resolution: production.resolution,
    restrictions: 'Gunakan informasi dari katalog. Tanpa harga.', cadence: 'Autopilot harian', cta: personaCTAs[product.persona][0],
  };
}

// Server-side writer for the owner's workspace: the owner's Gemini key when Gemini works from this server, else the
// server's own copywriter, else none (the local template is used). An account left in browser mode (the server's
// location was refused once) is tried from the server again every 6 hours, since nobody's browser is open here.
const SERVER_RETRY_MS = 6 * 3600_000;
let lastServerTry = 0;
async function ownerWriter(now = Date.now()): Promise<Writer | undefined> {
  if (geminiConnected(ADMIN_SPACE) && browserMode(ADMIN_SPACE) && now - lastServerTry >= SERVER_RETRY_MS) {
    lastServerTry = now;
    await tryServerMode(ADMIN_SPACE).catch(() => undefined);
  }
  if (geminiConnected(ADMIN_SPACE) && !browserMode(ADMIN_SPACE)) {
    return async messages => {
      try {
        return (await geminiText(ADMIN_SPACE, { json: true, system: messages.filter(m => m.role === 'system').map(m => m.content).join('\n'),
          prompt: messages.filter(m => m.role === 'user').map(m => m.content).join('\n\n') })).text;
      } catch { return undefined; }
    };
  }
  return aiCopywriterConfigured() ? undefined : async () => undefined;
}

// Without the AI the template caption is used; it still asks viewers to comment, just above its hashtags.
export function withCommentInvite(caption: string) {
  const blocks = caption.split('\n\n');
  const at = blocks.length > 1 && blocks[blocks.length - 1].startsWith('#') ? blocks.length - 1 : blocks.length;
  blocks.splice(at, 0, 'Menurut kamu cocok buat siapa? Tulis di komentar, ya.');
  return blocks.join('\n\n');
}

const hashtagsOf = (caption: string) => caption.match(/#[\p{L}\p{N}_]+/gu) ?? [];

export async function writeAutopilotDraft(slot: AutopilotSlot, recentCaptions: string[], write: Writer | undefined, now = Date.now()): Promise<Draft> {
  const brief = autopilotBrief(slot);
  const product = { name: slot.product.name, knowledge: slot.product.knowledge, category: slot.product.category };
  const avoidTags = recentCaptions.flatMap(hashtagsOf);
  const [caption, direction] = await Promise.all([
    aiCaption(brief, product, write, { avoidTags }).catch(() => undefined),
    aiVideoDirection(brief, product, write).catch(() => undefined),
  ]);
  return {
    id: randomUUID(), brief, product: slot.product, caption: (caption ?? withCommentInvite(contentCaption(brief as Parameters<typeof contentCaption>[0], slot.product))).slice(0, 1820),
    ...(direction ? { direction } : {}), scheduledAt: slot.scheduledAt, automatedAt: now,
    tiktokAccountId: slot.accountId, profileId: slot.profile.id,
  };
}

// Adds the drafts to the owner's workspace in one transaction. A draft whose slot was taken in the meantime (the
// owner scheduled something by hand while the AI was writing) is dropped, never moved onto someone else's time.
export function addAutopilotDrafts(drafts: Draft[]) {
  const path = process.env.ASKO_DB_PATH;
  if (!drafts.length || !path || !isAbsolute(path) || !process.env.ASKO_STORAGE_KEY) return 0;
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA busy_timeout=3000');
    db.exec('BEGIN IMMEDIATE');
    const row = db.prepare('SELECT version, payload FROM workspace WHERE id=1').get() as { version: number; payload: Uint8Array } | undefined;
    if (!row?.payload) { db.exec('ROLLBACK'); return 0; }
    const data = readPayload(row.payload);
    const taken = new Set(data.drafts.flatMap(item => item.scheduledAt ? [Math.floor(Date.parse(item.scheduledAt) / 60_000)] : []));
    const fresh = drafts.filter(item => !taken.has(Math.floor(Date.parse(item.scheduledAt!) / 60_000))).slice(0, Math.max(0, MAX_DRAFTS - data.drafts.length));
    if (!fresh.length) { db.exec('ROLLBACK'); return 0; }
    const parsed = workspaceSchema.safeParse({ ...data, drafts: [...fresh, ...data.drafts] });
    if (!parsed.success) { db.exec('ROLLBACK'); return 0; }
    db.prepare('UPDATE workspace SET version=version+1, payload=? WHERE id=1 AND version=?').run(writePayload(parsed.data), row.version);
    db.exec('COMMIT');
    return fresh.length;
  } catch { try { db.exec('ROLLBACK'); } catch { /* nothing to roll back */ } return 0; }
  finally { db.close(); }
}

function readOwnerWorkspace() {
  const path = process.env.ASKO_DB_PATH;
  if (!path || !isAbsolute(path) || !process.env.ASKO_STORAGE_KEY) return undefined;
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const row = db.prepare('SELECT payload FROM workspace WHERE id=1').get() as { payload: Uint8Array } | undefined;
    return row?.payload ? readPayload(row.payload) : undefined;
  } catch { return undefined; } finally { db.close(); }
}

// What the dashboard shows about Autopilot.
const holder = globalThis as typeof globalThis & { __asikoAutopilot?: { lastRun: number | null; created: number; lastCreatedAt: number | null; problems: Record<string, AutopilotProblem> } };
export const autopilotState = holder.__asikoAutopilot ??= { lastRun: null, created: 0, lastCreatedAt: null, problems: {} };

export async function runAutopilot(now = Date.now(), write?: Writer) {
  const data = readOwnerWorkspace();
  autopilotState.lastRun = now;
  if (!data) return 0;
  const { slots, problems } = planAutopilot(data, now);
  autopilotState.problems = problems;
  if (!slots.length) return 0;
  const writer = write ?? await ownerWriter(now);
  const drafts: Draft[] = [];
  for (const slot of slots) {
    // Captions of the account's latest videos (and of the ones written in this run) keep the hashtags varied.
    const recent = [...drafts, ...data.drafts].filter(item => item.tiktokAccountId === slot.accountId).slice(0, 5).map(item => item.caption);
    drafts.push(await writeAutopilotDraft(slot, recent, writer, now));
  }
  const added = addAutopilotDrafts(drafts);
  if (added) { autopilotState.created += added; autopilotState.lastCreatedAt = now; }
  return added;
}
