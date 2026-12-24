import { DatabaseSync } from 'node:sqlite';
import { isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import { aiCaption, aiCopywriterConfigured, aiVideoDirection, chat, type Writer } from './ai-copywriter';
import { contentCaption } from './content-caption';
import { captionCta, misfit, productKind } from '../../connector/product-lexicon.mjs';
import { activeTrends } from './trend-store';
import { listConnectorJobs } from './connector-jobs';
import { heldDraftIds } from './production-scheduler';
import { relayAvailable } from './gemini-relay';
import { nextProduct } from './catalog';
import { personaCTAs } from './domain';
import { ADMIN_SPACE, browserMode, geminiConnected, geminiText, tryServerMode } from './gemini';
import { MAIN_PROFILE, profilesOf, sameTikTokAccount as sameBoundAccount, syncTikTokBindings, usernameOfAccount, type BusinessProfile } from './profiles';
import { readPayload, writePayload } from './workspace-store';
import { workspaceSchema, type WorkspaceData } from './workspace-data';
import { listTikTokAccountIdentities } from './tiktok';
import { azkaLaneEnabled } from './render-lanes/azka';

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

export type AutopilotSlot = { accountId: string; profile: BusinessProfile; product: Product; scheduledAt: string; production: ProductionProfile; angle?: number };

// Each video of the same product is told from another angle, so three videos a day about one product are three
// different videos (another message, other spoken lines, another caption opening) and never the same one posted
// three times. `goal` is what the video must get across (also the caption's opening); `lines` are short spoken
// lines (the first at most three words, so it fits even a 10-second video) used when the AI writes no script.
export const AUTOPILOT_ANGLES: { goal: string; lines: string[] }[] = [
  { goal: 'lihat detail dan kualitasnya dari dekat', lines: ['Lihat detailnya, rapi.', 'Aslinya lebih cantik.', 'Kualitasnya kerasa banget.', 'Sesuai foto, beneran.', 'Rapi sampai ujung.', 'Nggak nyesel deh.'] },
  { goal: 'nyaman dan praktis untuk sehari-hari', lines: ['Praktis, nggak ribet.', 'Tiap hari aku pakai.', 'Nyaman banget, serius.', 'Favorit aku sekarang.', 'Enak dipakai lama.', 'Pas buat sehari-hari.'] },
  { goal: 'ide hadiah yang berguna untuk orang tersayang', lines: ['Ibu pasti suka.', 'Cocok banget buat hadiah.', 'Berguna setiap hari.', 'Hadiah yang kepakai.', 'Bikin orang senang.', 'Langsung kasih aja.'] },
  { goal: 'alasan banyak orang memilih yang ini', lines: ['Ini alasan aku pilih.', 'Detailnya bikin yakin.', 'Kualitasnya bikin balik.', 'Pantas jadi favorit.', 'Coba sendiri deh.', 'Aku juga ketagihan.'] },
  { goal: 'jawaban untuk pertanyaan yang sering ditanyakan pembeli', lines: ['Sesuai foto kok.', 'Banyak yang nanya ini.', 'Jawabannya: iya, bagus.', 'Gampang dirawat juga.', 'Aman buat dipakai.', 'Udah, jangan ragu.'] },
  { goal: 'sebelum beli, lihat dulu cara pakainya', lines: ['Cara pakainya gampang.', 'Lihat, begini saja.', 'Nggak pakai ribet.', 'Hasilnya langsung kelihatan.', 'Semua bisa kok.', 'Simpel banget, kan?'] },
];
// The same, for a culinary review: each video of one menu tells the viewer another reason to come and eat.
const FOOD_GOALS = ['review jujur menu andalan outlet ini', 'kuliner enak dengan harga yang ramah di kantong', 'rasa khas daerah yang jarang ada di tempat lain',
  'menu favorit pelanggan yang bikin balik lagi', 'cocok buat makan bareng keluarga atau teman', 'wajib coba kalau lewat daerah sini'];
// A drink is sipped and refreshes; a service is booked and shows its result. Neither is "dipakai sehari-hari".
const DRINK_GOALS = ['minuman segar yang pas buat cuaca panas', 'rasa yang bikin ketagihan dan pengin pesan lagi', 'teman nongkrong yang harganya ramah di kantong',
  'minuman favorit pelanggan yang paling sering dipesan', 'racikan khas yang jarang ada di tempat lain', 'wajib coba kalau lagi haus dan lewat sini'];
const SERVICE_GOALS = ['hasil kerja yang rapi dan bisa dipercaya', 'proses pengerjaan dari awal sampai selesai', 'solusi untuk masalah yang sering dialami pelanggan',
  'alasan pelanggan datang lagi', 'jawaban untuk pertanyaan yang sering ditanyakan calon pelanggan', 'cara mudah menjadwalkan layanan'];
// What is sold, from the product's own words, its category and the persona (connector/product-lexicon.mjs).
export const slotKind = (slot: Pick<AutopilotSlot, 'product'>) =>
  productKind({ persona: slot.product.persona, category: slot.product.category, name: slot.product.name, knowledge: slot.product.knowledge });
// The goods angles whose message fits this kind (a health drink is not "dipakai"); the rest are skipped.
const fittingAngles = (kind: string) => {
  const list = AUTOPILOT_ANGLES.filter(angle => !misfit(angle.goal, kind));
  return list.length ? list : AUTOPILOT_ANGLES;
};
export function goalOf(slot: Pick<AutopilotSlot, 'angle' | 'product'>) {
  const kind = slotKind(slot), at = slot.angle ?? 0;
  if (kind === 'minuman') return DRINK_GOALS[at % DRINK_GOALS.length];
  if (kind === 'makanan' || slot.product.food) return FOOD_GOALS[at % FOOD_GOALS.length];
  if (['jasa', 'pendidikan', 'hospitality', 'hiburan'].includes(kind)) return SERVICE_GOALS[at % SERVICE_GOALS.length];
  const angles = fittingAngles(kind);
  return angles[at % angles.length].goal;
}
// Spoken lines without the AI: as many as the video has beats between its hook and its call to action (the
// renderer fills beats in order, so one more would replace the call to action).
const middleBeats: Record<string, number> = { '8': 1, '10': 1, '15': 2, '20': 3, '25': 4, '30': 6 };
export function templateDirection(slot: AutopilotSlot) {
  // Lines that name a use ("pakai") fit goods only; food, drinks and services keep the renderer's own lines, which
  // are written for their kind (connector/product-lexicon.mjs). A line that does not fit the kind is left out.
  if (!['SELLER', 'AFFILIATOR'].includes(slot.product.persona)) return undefined;
  const kind = slotKind(slot);
  if (['makanan', 'minuman', 'jasa', 'pendidikan', 'hospitality', 'hiburan'].includes(kind)) return undefined;
  const angles = fittingAngles(kind);
  const lines = angles[(slot.angle ?? 0) % angles.length].lines.filter(line => !misfit(line, kind));
  if (!lines.length) return undefined;
  return { lines: lines.slice(0, middleBeats[slot.production.duration] ?? 1),
    product_notes: slot.product.knowledge.replace(/\s+/g, ' ').trim().slice(0, 300) };
}
export type AutopilotProblem = 'no_business_profile' | 'no_products' | 'quota_full';
export type TikTokAccountIdentity = { accountId: string; username?: string };
export type AutopilotDiagnostic = { code: AutopilotProblem; account: string; profiles: string[]; detail: string; profileId?: string; profileName?: string };

const ownerOf = (item: { profileId?: string }) => item.profileId ?? MAIN_PROFILE;
const wibDay = (instant: number) => new Date(instant + 7 * 3600_000).toISOString().slice(0, 10);
const cleanUsername = (value?: string) => {
  const username = value?.trim().replace(/^@/, '').toLowerCase();
  return username && /^[a-z0-9_.]{2,24}$/.test(username) ? username : undefined;
};
const usernameOf = (accountId: string, identities: TikTokAccountIdentity[]) =>
  cleanUsername(accountId.startsWith('browser:') ? accountId.slice('browser:'.length)
    : identities.find(item => item.accountId === accountId)?.username);
const accountLabel = (accountId: string, identities: TikTokAccountIdentity[]) => {
  const username = usernameOf(accountId, identities);
  return username ? '@' + username : 'akun TikTok terpilih';
};
const sameTikTokAccount = (a: string, b: string, identities: TikTokAccountIdentity[], storedA?: string, storedB?: string) =>
  sameBoundAccount(a, b, identities, storedA, storedB);
const activeProductsFor = (data: Data, profile: BusinessProfile) =>
  (data.products ?? []).filter(item => ownerOf(item) === profile.id && item.weight > 0 && item.persona === profile.persona);

// Business profiles for this TikTok account. The same account may be stored as an OAuth open_id in one place and
// browser:<username> in another; those match only when a known username proves they are the same account. When
// several profiles point at the account, Autopilot uses one with active products in its own persona, never a
// zero-product profile merely because it appears first.
function businessProfilesFor(data: Data, production: ProductionProfile, identities: TikTokAccountIdentity[]) {
  const list = profilesOf(data);
  // Locked binding first: the production profile names its business profile explicitly.
  const bound = production.businessProfileId ? list.find(item => item.id === production.businessProfileId) : undefined;
  if (bound) {
    // Explicit binding with a proven username mismatch is a blocker, never
    // a reason to silently pick another profile.
    return (!production.tiktokUsername || !bound.tiktokUsername ||
      production.tiktokUsername === bound.tiktokUsername) ? [bound] : [];
  }
  const linked = list.filter(item => item.tiktokAccountId &&
    sameTikTokAccount(item.tiktokAccountId, production.accountId, identities, item.tiktokUsername, production.tiktokUsername));
  // Single-profile legacy fallback only when no username proves this is a
  // different (foreign) account.
  const candidates = linked.length ? linked
    : list.length === 1 && !production.tiktokUsername ? list : [];
  return candidates.sort((a, b) => activeProductsFor(data, b).length - activeProductsFor(data, a).length);
}

// Which drafts Autopilot should create now. Pure: reads the workspace, changes nothing.
// Slot Diana 5/hari keputusan Cak 2026-12-25 01.42 WIB.
export const DIANA_AZKA_SLOTS = ['07:00', '09:00', '12:30', '15:00', '20:00'];
export function planAutopilot(data: Data, now = Date.now(), limit = AUTOPILOT_BATCH, identities: TikTokAccountIdentity[] = [], horizonDays = 2, azkaMode = false) {
  // Safe legacy migration: lock profile<->account<->production only on proven username/binding/draft
  // evidence, so a lost profile link (Diana @diana.livina) heals instead of waiting forever.
  syncTikTokBindings(data, identities);
  const slots: AutopilotSlot[] = [];
  const problems: Record<string, AutopilotProblem> = {};
  const diagnostics: Record<string, AutopilotDiagnostic> = {};
  // Schedule slots are per TikTok account: two profiles may post at the same
  // minute (Diana 09.00 and ASIKO 09.00), so a global minute set starves the
  // second account forever.
  const taken = new Set(data.drafts.flatMap(item => item.scheduledAt ? [`${item.tiktokAccountId ?? ''}:${Math.floor(Date.parse(item.scheduledAt) / 60_000)}`] : []));
  let room = MAX_DRAFTS - data.drafts.length;
  const today = wibDay(now);
  // Horizon stok: bawaan hari ini+besok; lane azka mengisi stok
  // terjadwal sampai 30 hari (150 konten pada 5/hari) yang disimpan
  // ASIKO dan dijadwalkan bergulir ke TikTok dalam jendela platform.
  const days = Array.from({ length: Math.max(1, Math.min(31, horizonDays)) },
    (_, index) => wibDay(now + index * 86_400_000));
  void today;
  for (const production of data.productionProfiles ?? []) {
    if (!production.enabled || !production.autopilot) continue;
    const accountId = production.accountId;
    const candidates = businessProfilesFor(data, production, identities);
    const profile = candidates[0];
    const account = production.tiktokUsername ? '@' + production.tiktokUsername : accountLabel(accountId, identities);
    if (!profile) {
      problems[accountId] = 'no_business_profile';
      const linked = profilesOf(data).filter(item => item.tiktokAccountId || item.tiktokUsername)
        .map(item => `${item.name} (${item.tiktokUsername ? '@' + item.tiktokUsername : accountLabel(item.tiktokAccountId!, identities)})`);
      diagnostics[accountId] = { code: 'no_business_profile', account, profiles: linked,
        detail: `Produksi Autopilot ${account} tidak cocok dengan profil bisnis mana pun${linked.length ? '; profil terhubung: ' + linked.join(', ') : ''}. Pilih akun ini secara eksplisit pada profil bisnis yang benar.` };
      continue;
    }
    const products = activeProductsFor(data, profile);
    if (!products.length) {
      problems[accountId] = 'no_products';
      diagnostics[accountId] = { code: 'no_products', account, profileId: profile.id, profileName: profile.name, profiles: candidates.map(item => item.name),
        detail: `Profil ${candidates.map(item => item.name).join(', ')} terhubung ke ${account}, tetapi tidak ada produk aktif dengan persona yang cocok.` };
      continue;
    }
    const mine = data.drafts.filter(item => item.tiktokAccountId === accountId);
    const used = mine.flatMap(item => item.automatedAt && item.product ? [item.product.id] : []);
    const dianaAzka = azkaMode && production.tiktokUsername?.replace(/^@/, '') === 'diana.livina';
    const perDay = dianaAzka ? 5 : production.videosPerDay;
    const times = dianaAzka ? DIANA_AZKA_SLOTS
      : [...new Set(production.recommendedTimes)].sort().slice(0, perDay);
    for (const day of days) {
      // Videos already planned for this account that day, by hand or by Autopilot, count toward its daily number.
      let planned = mine.filter(item => item.scheduledAt && wibDay(Date.parse(item.scheduledAt)) === day).length;
      for (const time of times) {
        if (planned >= perDay || slots.length >= limit) break;
        const instant = Date.parse(`${day}T${time}:00+07:00`);
        const minute = Math.floor(instant / 60_000);
        if (instant < now + AUTOPILOT_LEAD_MS || taken.has(`${accountId}:${minute}`)) continue;
        if (room <= 0) { problems[accountId] = 'quota_full'; diagnostics[accountId] = { code: 'quota_full', account, profileId: profile.id, profileName: profile.name, profiles: [profile.name], detail: `Kuota konten profil ${profile.name} untuk ${account} penuh.` }; break; }
        const product = nextProduct(products, used) as Product | undefined;
        if (!product) break;
        // The angle follows how many videos of this product Autopilot made before, so consecutive ones differ.
        const angle = used.filter(id => id === product.id).length;
        slots.push({ accountId, profile, product, production, scheduledAt: new Date(instant).toISOString(), angle });
        taken.add(`${accountId}:${minute}`); used.push(product.id); planned++; room--;
      }
    }
  }
  return { slots, problems, diagnostics };
}

// The brief Autopilot writes for a product, in the same shape as the one-click "Buat otomatis" in Produk.
export function autopilotBrief(slot: AutopilotSlot): Brief {
  const { product, profile, production } = slot;
  return {
    title: product.name.slice(0, 100), persona: product.persona, goal: goalOf(slot).slice(0, 200),
    // Audience is the viewers, never the profile/owner name: 'Calon pelanggan Diana' made the AI open with 'Hai Diana' on Diana's own account.
    audience: ('Penonton TikTok yang mencari ' + (product.category || 'produk ini')).slice(0, 200), tone: 'Ramah', duration: production.duration, resolution: production.resolution,
    // A culinary review says the outlet's real price; every other video leaves prices to the cart or the shop.
    restrictions: product.food ? 'Gunakan informasi dari katalog. Harga sesuai katalog.' : 'Gunakan informasi dari katalog. Tanpa harga.',
    cadence: 'Autopilot harian', cta: personaCTAs[product.persona][0],
  };
}

// Server-side writer for the owner's workspace: the owner's Gemini key when Gemini works from this server, else the
// server's own copywriter, else none (the local template is used). An account left in browser mode (the server's
// location was refused once) is tried from the server again every 6 hours, since nobody's browser is open here.
const SERVER_RETRY_MS = 6 * 3600_000;
let lastServerTry = 0;
async function ownerWriter(now = Date.now()): Promise<Writer | undefined> {
  // A connector that carries Gemini calls (gemini-relay.ts) makes the server likely to work: tried every 10 minutes then.
  if (geminiConnected(ADMIN_SPACE) && browserMode(ADMIN_SPACE) && now - lastServerTry >= (relayAvailable() ? 10 * 60_000 : SERVER_RETRY_MS)) {
    lastServerTry = now;
    await tryServerMode(ADMIN_SPACE).catch(() => undefined);
  }
  if (geminiConnected(ADMIN_SPACE) && !browserMode(ADMIN_SPACE)) {
    return async messages => {
      try {
        return (await geminiText(ADMIN_SPACE, { json: true, system: messages.filter(m => m.role === 'system').map(m => m.content).join('\n'),
          prompt: messages.filter(m => m.role === 'user').map(m => m.content).join('\n\n') })).text;
      // Gemini's free quota ran out (or Google is busy): the server's own provider writes instead, when one is set.
      } catch { return aiCopywriterConfigured() ? chat(messages) : undefined; }
    };
  }
  return aiCopywriterConfigured() ? undefined : async () => undefined;
}

function captionCtaFor(brief: Brief, slot: AutopilotSlot) {
  const kind = productKind({ persona: brief.persona, category: slot.product.category, name: slot.product.name, knowledge: slot.product.knowledge });
  return captionCta(kind, brief.cta, `${slot.profile.id}|${slot.scheduledAt}`);
}
// Without the AI the template caption is used; it still asks viewers to comment, just above its hashtags.
export function withCommentInvite(caption: string, ctaCaption?: string) {
  const blocks = caption.split('\n\n');
  const at = blocks.length > 1 && blocks[blocks.length - 1].startsWith('#') ? blocks.length - 1 : blocks.length;
  // The caption carries the same rotated CTA the video speaks (seeded by
  // profile + schedule), so caption and final dialog never disagree.
  const invite = ctaCaption ?? 'Menurut kamu cocok buat siapa? Tulis di komentar, ya.';
  if (!caption.toLowerCase().includes(invite.toLowerCase().slice(0, 24))) blocks.splice(at, 0, invite);
  return blocks.join('\n\n');
}

const hashtagsOf = (caption: string) => caption.match(/#[\p{L}\p{N}_]+/gu) ?? [];

// `recentLines`: what the account's last videos said (spoken lines, caption openings), so the AI words this one differently.
export async function writeAutopilotDraft(slot: AutopilotSlot, recentCaptions: string[], write: Writer | undefined, now = Date.now(), recentLines: string[] = []): Promise<Draft> {
  const brief = autopilotBrief(slot);
  const product = { name: slot.product.name, knowledge: slot.product.knowledge, category: slot.product.category, kind: slotKind(slot),
    ...(slot.product.persona === 'UMKM_OFFLINE' && slot.product.food ? { food: slot.product.food, dialect: slot.profile.dialect } : {}) };
  const avoidTags = recentCaptions.flatMap(hashtagsOf);
  const avoidLines = [...recentLines, ...recentCaptions.map(caption => caption.split('\n')[0] ?? '')].map(line => line.trim()).filter(Boolean).slice(0, 20);
  const trends = (() => { try { return activeTrends(now); } catch { return []; } })();
  const [caption, direction] = await Promise.all([
    aiCaption(brief, product, write, { avoidTags, avoidLines, trends }).catch(() => undefined),
    aiVideoDirection(brief, product, write, { avoidLines, trends }).catch(() => undefined),
  ]);
  return {
    id: randomUUID(), brief, product: slot.product, caption: withCommentInvite(caption ?? contentCaption(brief as Parameters<typeof contentCaption>[0], slot.product, `${slot.profile.id}|${slot.scheduledAt}`), captionCtaFor(brief, slot)).slice(0, 1820),
    ...((direction ?? templateDirection(slot)) ? { direction: direction ?? templateDirection(slot) } : {}), scheduledAt: slot.scheduledAt, automatedAt: now,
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
    // Per-account slot check, same as planAutopilot.
    const taken = new Set(data.drafts.flatMap(item => item.scheduledAt ? [`${item.tiktokAccountId ?? ''}:${Math.floor(Date.parse(item.scheduledAt) / 60_000)}`] : []));
    const fresh = drafts.filter(item => { const key = `${item.tiktokAccountId ?? ''}:${Math.floor(Date.parse(item.scheduledAt!) / 60_000)}`; if (taken.has(key)) return false; taken.add(key); return true; }).slice(0, Math.max(0, MAX_DRAFTS - data.drafts.length));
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
const holder = globalThis as typeof globalThis & { __asikoAutopilot?: { lastRun: number | null; created: number; lastCreatedAt: number | null; problems: Record<string, AutopilotProblem>; diagnostics?: Record<string, AutopilotDiagnostic> } };
export const autopilotState = holder.__asikoAutopilot ??= { lastRun: null, created: 0, lastCreatedAt: null, problems: {}, diagnostics: {} };

// Drafts written before angles existed: every video of a product had the same brief, so with the template writer
// the same caption and script, i.e. one video posted several times. Those not rendered yet are rewritten: the first
// of each group stays, the others get the next angles (message, caption opening, spoken lines). Drafts that already
// differ (written by the AI) and drafts whose render started are left alone. Returns how many were rewritten.
export function rewriteRepeatedDrafts(data: Data, now = Date.now(), started = new Set<string>()) {
  const groups = new Map<string, Draft[]>();
  for (const draft of data.drafts) {
    if (!draft.automatedAt || !draft.product || !draft.scheduledAt || Date.parse(draft.scheduledAt) < now + 3600_000 || started.has(draft.id)) continue;
    if (draft.brief.goal !== ('Kenalkan ' + draft.product.name).slice(0, 200)) continue;
    const key = (draft.tiktokAccountId ?? '') + '|' + draft.product.id;
    groups.set(key, [...(groups.get(key) ?? []), draft]);
  }
  let changed = 0;
  for (const list of groups.values()) {
    if (list.length < 2 || new Set(list.map(item => item.caption)).size === list.length) continue;
    list.sort((a, b) => Date.parse(a.scheduledAt!) - Date.parse(b.scheduledAt!));
    const production = (data.productionProfiles ?? []).find(item => item.accountId === list[0].tiktokAccountId);
    list.forEach((draft, index) => {
      const slot = { angle: index, product: draft.product!, production: production ?? { duration: draft.brief.duration } } as AutopilotSlot;
      draft.brief = { ...draft.brief, goal: goalOf(slot) };
      if (index === 0) return;
      draft.caption = withCommentInvite(contentCaption(draft.brief as Parameters<typeof contentCaption>[0], draft.product, `${draft.profileId ?? 'main'}|${draft.scheduledAt ?? ''}`)).slice(0, 1820);
      const direction = templateDirection(slot);
      if (direction) draft.direction = direction;
      changed++;
    });
  }
  return changed;
}

// Drafts are capped (MAX_DRAFTS, the largest plan). Posted history would fill the list and stop Autopilot for good
// ("quota_full"), so when fewer than PRUNE_BELOW places are left, the oldest videos whose posting time passed more
// than a week ago are removed until PRUNE_TO remain. Videos held by the visual check, videos still in the render
// queue and drafts without a posting time are never removed. Returns how many were removed.
export const PRUNE_BELOW = 40, PRUNE_TO = 300, PRUNE_AGE_MS = 7 * 86_400_000;
export function pruneOldDrafts(data: Data, now = Date.now(), keep = new Set<string>()) {
  if (MAX_DRAFTS - data.drafts.length >= PRUNE_BELOW) return 0;
  const old = data.drafts.filter(item => item.scheduledAt && Date.parse(item.scheduledAt) < now - PRUNE_AGE_MS && !keep.has(item.id))
    .sort((a, b) => Date.parse(a.scheduledAt!) - Date.parse(b.scheduledAt!));
  const remove = new Set(old.slice(0, Math.max(0, data.drafts.length - PRUNE_TO)).map(item => item.id));
  if (remove.size) data.drafts = data.drafts.filter(item => !remove.has(item.id));
  return remove.size;
}

function savePrune(now: number) {
  const path = process.env.ASKO_DB_PATH;
  if (!path || !isAbsolute(path) || !process.env.ASKO_STORAGE_KEY) return 0;
  let keep: Set<string>;
  try { keep = new Set([...listConnectorJobs(500).filter(job => job.state !== 'done' && job.state !== 'failed').map(job => job.draftId), ...heldDraftIds()]); } catch { return 0; }
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA busy_timeout=3000');
    db.exec('BEGIN IMMEDIATE');
    const row = db.prepare('SELECT version, payload FROM workspace WHERE id=1').get() as { version: number; payload: Uint8Array } | undefined;
    if (!row?.payload) { db.exec('ROLLBACK'); return 0; }
    const data = readPayload(row.payload);
    const removed = pruneOldDrafts(data, now, keep);
    const parsed = removed ? workspaceSchema.safeParse(data) : undefined;
    if (!parsed?.success) { db.exec('ROLLBACK'); return 0; }
    db.prepare('UPDATE workspace SET version=version+1, payload=? WHERE id=1 AND version=?').run(writePayload(parsed.data), row.version);
    db.exec('COMMIT');
    return removed;
  } catch { try { db.exec('ROLLBACK'); } catch { /* nothing to roll back */ } return 0; }
  finally { db.close(); }
}

function saveRewrites(now: number) {
  const path = process.env.ASKO_DB_PATH;
  if (!path || !isAbsolute(path) || !process.env.ASKO_STORAGE_KEY) return 0;
  let started: Set<string>;
  try { started = new Set(listConnectorJobs(200).filter(job => job.state !== 'queued').map(job => job.draftId)); } catch { return 0; }
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA busy_timeout=3000');
    db.exec('BEGIN IMMEDIATE');
    const row = db.prepare('SELECT version, payload FROM workspace WHERE id=1').get() as { version: number; payload: Uint8Array } | undefined;
    if (!row?.payload) { db.exec('ROLLBACK'); return 0; }
    const data = readPayload(row.payload);
    const changed = rewriteRepeatedDrafts(data, now, started);
    const parsed = changed ? workspaceSchema.safeParse(data) : undefined;
    if (!parsed?.success) { db.exec('ROLLBACK'); return 0; }
    db.prepare('UPDATE workspace SET version=version+1, payload=? WHERE id=1 AND version=?').run(writePayload(parsed.data), row.version);
    db.exec('COMMIT');
    return changed;
  } catch { try { db.exec('ROLLBACK'); } catch { /* nothing to roll back */ } return 0; }
  finally { db.close(); }
}

export async function runAutopilot(now = Date.now(), write?: Writer) {
  savePrune(now);
  saveRewrites(now);
  const data = readOwnerWorkspace();
  autopilotState.lastRun = now;
  if (!data) return 0;
  // Lane azka: briefing responsif produk baru + stok 30 hari.
  // Batch besar supaya 150 draft terisi dalam hitungan putaran,
  // bukan 3 per 10 menit; produk baru langsung ikut rotasi
  // nextProduct (defisit terbesar) pada putaran berikutnya.
  const azka = azkaLaneEnabled();
  const batch = azka ? Math.max(1, Number(process.env.ASIKO_AUTOPILOT_BATCH) || 25) : AUTOPILOT_BATCH;
  const horizon = azka ? Math.max(1, Number(process.env.ASIKO_AUTOPILOT_HORIZON_DAYS) || 30) : 2;
  const { slots, problems, diagnostics } = planAutopilot(data, now, batch, listTikTokAccountIdentities(), horizon, azka);
  autopilotState.problems = problems;
  autopilotState.diagnostics = diagnostics;
  if (!slots.length) return 0;
  const writer = write ?? await ownerWriter(now);
  const drafts: Draft[] = [];
  for (const slot of slots) {
    // Captions of the account's latest videos (and of the ones written in this run) keep the hashtags varied.
    const mine = [...drafts, ...data.drafts].filter(item => item.tiktokAccountId === slot.accountId).slice(0, 5);
    const lines = mine.flatMap(item => item.direction?.lines ?? []);
    drafts.push(await writeAutopilotDraft(slot, mine.map(item => item.caption), writer, now, lines));
  }
  const added = addAutopilotDrafts(drafts);
  if (added) { autopilotState.created += added; autopilotState.lastCreatedAt = now; }
  return added;
}
