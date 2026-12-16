import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { assembleVideo } from './assemble-video';
import { completeConnectorJob, getConnectorJob, recordBilling, recordSlotUse, reviveInterruptedJob } from './connector-jobs';
import { editStyle } from './edit-style';
import { cleanCaption } from './content-caption';
import { maxTikTokVideoBytes } from './tiktok-video';
import { directPostCreator } from './tiktok-direct-post';
import { enqueueDirectJob } from './tiktok-direct-queue';
import { moveLateDraft } from './production-scheduler';
import { workspaceSchema } from './workspace-data';
import { nextRecommendedSlot, type FlowDuration } from './domain';
import { activeCharacter, characterImage } from './characters';
import { checkFoodClips, checkProductClips, productQcNote, qcNote, type QcAsk, type QcResult, type QcSummary } from './food-qc';
import { profileForDraft } from './profiles';
import { activeBackground, mediaImage, productPhotos } from './media';
import { coverPhoto, ensureProductLook, hasProductPhoto, productLook } from './product-look';
import { foodPlan } from './food-plan';
import { assembleFoodReview, type FoodInserts } from './food-edit';
import { burnSubtitles } from './video-subtitles';
import { buildScenes } from '../../connector/flow-prompt.mjs';
import { ADMIN_SPACE, GeminiError, browserMode, geminiConnected, geminiText } from './gemini';
import { isBrowserAccount } from './browser-tiktok';
import { activeTikTokAccountId } from './tiktok';
import { productKind, wornSlot } from '../../connector/product-lexicon.mjs';

export class DeliveryError extends Error {
  readonly status: number;
  constructor(code: string, status: number) { super(code); this.status = status; }
}

type Clip = { bytes: Buffer; duration: number };

// Reads and decrypts the stored workspace (one encrypted row). The connector only ever sends ids, never content.
function readWorkspace(draftId: string) {
  const path = process.env.ASKO_DB_PATH;
  if (!path || !isAbsolute(path)) throw new DeliveryError('workspace_unavailable', 503);
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS workspace (id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, payload BLOB NOT NULL)');
    const row = db.prepare('SELECT payload FROM workspace WHERE id=1').get() as { payload: Uint8Array } | undefined;
    if (!row?.payload) return undefined;
    const bytes = Buffer.from(row.payload);
    const decipher = createDecipheriv('aes-256-gcm', Buffer.from(process.env.ASKO_STORAGE_KEY!, 'hex'), bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(12, 28));
    const data = workspaceSchema.parse(JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8')));
    const draft = data.drafts.find(item => item.id === draftId);
    // The draft's own business profile decides its voice and character, not the profile open in the dashboard.
    return { draft, profile: draft ? profileForDraft(data, draft) : data.profile,
      productionProfiles: data.productionProfiles ?? [], flowAccounts: data.flowAccounts ?? [],
      accountSlots: data.accountSlots, accountSlotTombstones: data.accountSlotTombstones,
      profiles: data.profiles, activeProfileId: data.activeProfileId, plan: data.plan };
  } finally { db.close(); }
}

// Reads the stored draft.
export function readDraft(draftId: string) {
  return readWorkspace(draftId)?.draft;
}

export function productionConfigForDraft(draftId:string) {
  const value=readWorkspace(draftId);
  if(!value?.draft)return;
  return {draft:value.draft,productionProfiles:value.productionProfiles};
}

// Slot metadata for the draft's business profile, for queue control. The
// shared production workspace is the only workspace this queue serves today.
export function slotSourceForDraft(draftId: string) {
  try {
    const value = readWorkspace(draftId);
    if (!value?.draft) return undefined;
    return {
      businessProfileId: value.draft.profileId ?? 'main',
      planId: value.plan,
      data: {
        accountSlots: value.accountSlots, accountSlotTombstones: value.accountSlotTombstones,
        profiles: value.profiles,
        activeProfileId: value.activeProfileId, flowAccounts: value.flowAccounts,
      },
    };
  } catch { return undefined; }
}

export function postingTimeForDraft(draftId:string){
  try{return readWorkspace(draftId)?.draft?.scheduledAt;}catch{return undefined;}
}

// The briefing flow may create an automatic schedule at save time. This guarded fallback is for drafts
// made before that UI existed: ensure one schedule/profile atomically, then queue the same draft.
export function prepareDraftForProduction(draftId:string,accountId:string) {
  const path=process.env.ASKO_DB_PATH;if(!path||!isAbsolute(path))throw new DeliveryError('workspace_unavailable',503);
  const db=new DatabaseSync(path);
  try{
    db.exec('PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS workspace (id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, payload BLOB NOT NULL); BEGIN IMMEDIATE');
    const row=db.prepare('SELECT version,payload FROM workspace WHERE id=1').get() as {version:number;payload:Uint8Array}|undefined;
    if(!row)throw new DeliveryError('workspace_unavailable',503);
    const bytes=Buffer.from(row.payload);const decipher=createDecipheriv('aes-256-gcm',Buffer.from(process.env.ASKO_STORAGE_KEY!,'hex'),bytes.subarray(0,12));decipher.setAuthTag(bytes.subarray(12,28));
    const data=workspaceSchema.parse(JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]).toString('utf8')));
    const draft=data.drafts.find(item=>item.id===draftId);if(!draft)throw new DeliveryError('draft_not_found',404);
    const profiles=[...(data.productionProfiles??[])];let profile=profiles.find(item=>item.accountId===accountId);
    if(!profile){profile={accountId,videosPerDay:1,duration:(draft.brief.duration as FlowDuration),resolution:draft.brief.resolution??'720p',recommendedTimes:['19:00'],enabled:true};profiles.push(profile);}
    if(!draft.scheduledAt)draft.scheduledAt=nextRecommendedSlot(Date.now(),profile.recommendedTimes,data.drafts.flatMap(item=>item.scheduledAt?[item.scheduledAt]:[]));
    const payloadData=workspaceSchema.parse({...data,productionProfiles:profiles});
    const iv=randomBytes(12);const cipher=createCipheriv('aes-256-gcm',Buffer.from(process.env.ASKO_STORAGE_KEY!,'hex'),iv);const encrypted=Buffer.concat([cipher.update(JSON.stringify(payloadData),'utf8'),cipher.final()]);const payload=Buffer.concat([iv,cipher.getAuthTag(),encrypted]);
    db.prepare('UPDATE workspace SET version=version+1,payload=? WHERE id=1 AND version=?').run(payload,row.version);
    db.exec('COMMIT');
    return {draft,profile};
  }catch(error){try{db.exec('ROLLBACK')}catch{};if(error instanceof DeliveryError)throw error;throw new DeliveryError('workspace_unavailable',503)}
  finally{db.close()}
}

// Who appears in the video: the active character made in Karakter (its gender sets the voice and its written look
// goes into every scene), else the profile's voice and the optional name of a character kept in Google Flow.
function castFor(profile: { id?: string; voice?: string; characterName?: string } | undefined) {
  const made = (() => { try { return activeCharacter(ADMIN_SPACE, profile?.id ?? 'main'); } catch { return undefined; } })();
  // The profile's active background (Background konten) sets where the video is filmed: its written look goes into
  // every scene, and its photo is fetched by the connector (/api/connector/product-photo?kind=background) as a
  // reference image for Flow, so the place stays the same whatever product is filmed.
  const place = placeFor(profile);
  const settingLook = place && place.look.length >= 20 ? place.look : undefined;
  const background = place ? true : undefined;
  // A character made in Asiko has a photo: the connector fetches it (?kind=character) as Flow's reference of the face.
  if (made) return { voice: made.gender, character: made.name, characterLook: made.look, settingLook, background, characterPhoto: true };
  return { voice: profile?.voice === 'male' ? 'male' : 'female', character: profile?.characterName || undefined, settingLook, background };
}
function placeFor(profile: { id?: string } | undefined) {
  try { return activeBackground(ADMIN_SPACE, profile?.id ?? 'main'); } catch { return undefined; }
}
// The photo of the active character of the draft's business profile (Karakter), if it has one.
export function characterPhotoForDraft(draftId: string) {
  try {
    const profile = (readWorkspace(draftId)?.profile as { id?: string } | undefined)?.id ?? 'main';
    const made = activeCharacter(ADMIN_SPACE, profile);
    return made ? characterImage(ADMIN_SPACE, made.id) : undefined;
  } catch { return undefined; }
}
// The photo of the active background of the draft's business profile (Background konten), if it has one.
export function backgroundPhotoForDraft(draftId: string) {
  try {
    const place = placeFor({ id: (readWorkspace(draftId)?.profile as { id?: string } | undefined)?.id });
    return place ? mediaImage(ADMIN_SPACE, place.id) : undefined;
  } catch { return undefined; }
}

// Only the brief leaves the server for rendering. Caption, schedule and product stay on the server: the
// connector needs the creative direction, not the data that decides what gets published and when.
// `voice` is the character chosen on the account's profile: the voice follows that character.
export function briefForDraft(draftId: string) {
  try {
    const value = readWorkspace(draftId);
    const { draft, profile } = value ?? {};
    return draft ? { title: draft.brief.title, goal: draft.brief.goal, audience: draft.brief.audience,
      tone: draft.brief.tone, persona: draft.brief.persona, restrictions: draft.brief.restrictions, cta: draft.brief.cta,
      ...castFor(profile), product: draft.product ? {name:draft.product.name,knowledge:draft.product.knowledge,category:draft.product.category,
        // What the product looks like, read from its first photo in Menu Produk (lib/product-look): Flow never sees
        // that photo, only these words, so without them it shows a product of its own.
        ...(productLook(draft.product.id) ? { look: productLook(draft.product.id) } : {}),
        // The product has a photo: the connector fetches it (/api/connector/product-photo) as Flow's second reference.
        ...(hasProductPhoto(draft.product.id) ? { photo: true } : {})} : undefined,
      // What KIND of product (drink, food, fashion, service…) decides its words and actions; the draft id keeps the
      // template choices stable for this video and different from the next one (connector/product-lexicon.mjs).
      category: draft.product?.category || profile?.category, seed: draftId,
      kind: productKind({ persona: draft.brief.persona, category: draft.product?.category || profile?.category,
        name: draft.product?.name ?? draft.brief.title, knowledge: draft.product?.knowledge }),
      // Review kuliner: the outlet's price, name and place, and the creator's dialect (connector/food-review.mjs).
      ...(draft.brief.persona === 'UMKM_OFFLINE' && draft.product?.food ? { food: draft.product.food, dialect: profile?.dialect } : {}),
      direction: draft.direction, ...scriptOptions(value) } : undefined;
  } catch { return undefined; }
}
/**
 * Whether a brief is complete enough to hand to a connector. The claim guard
 * on the connector refuses a job without a brief object, so the server must
 * check before claiming: a missing/incomplete brief parks (or stays queued)
 * with a visible reason instead of being handed out, refused, expiring, and
 * handed out again forever.
 */
export function validBriefForClaim(brief: unknown): boolean {
  if (!brief || typeof brief !== 'object' || Array.isArray(brief)) return false;
  const value = brief as Record<string, unknown>;
  const text = (key: string) => typeof value[key] === 'string' && (value[key] as string).trim().length > 0;
  if (!text('title') || !text('goal') || !text('persona') || !text('cta')) return false;
  if (value.voice !== undefined && value.voice !== 'male' && value.voice !== 'female') return false;
  if (value.product !== undefined) {
    if (!value.product || typeof value.product !== 'object') return false;
    const name = (value.product as Record<string, unknown>).name;
    if (typeof name !== 'string' || !name.trim()) return false;
  }
  return true;
}

// Makes sure the draft's product has its written look before the brief is sent (at most `timeoutMs`; the video is
// made without it when Gemini is not connected or too slow, and the look is kept for the next video).
export async function readyProductLook(draftId: string, timeoutMs = 10_000) {
  try { const id = readWorkspace(draftId)?.draft?.product?.id; return id ? await ensureProductLook(id, ADMIN_SPACE, timeoutMs) : ''; }
  catch { return ''; }
}
// Produksi akun's script options for the draft's TikTok account: the greeting and the comment question.
function scriptOptions(value: ReturnType<typeof readWorkspace>) {
  const production = value?.draft ? value.productionProfiles.find(item => item.accountId === value.draft!.tiktokAccountId) : undefined;
  return { ...(production?.greeting ? { greeting: production.greeting } : {}), ...(production?.commentAsk === false ? { commentAsk: false } : {}) };
}

// The resolution the user chose for this draft's video, so it is rendered, and charged, as they were told it would be.
// Undefined for a brief saved before resolutions existed.
// Length and resolution of a video: the business profile's production settings (per TikTok account, so each
// profile/persona can have its own), unless they were changed for this one video, until its render starts.
function qualityForDraft(draftId: string) {
  try {
    const value = readWorkspace(draftId);
    const draft = value?.draft;
    if (!draft) return undefined;
    const production = draft.qualityOverride ? undefined : value.productionProfiles.find(item => item.accountId === draft.tiktokAccountId);
    return { duration: production?.duration ?? draft.brief.duration, resolution: production?.resolution ?? draft.brief.resolution };
  } catch { return undefined; }
}
export function durationForDraft(draftId: string) {
  const value = Number(qualityForDraft(draftId)?.duration);
  return Number.isInteger(value) && value > 0 ? value : undefined;
}
export function resolutionForDraft(draftId: string) {
  return qualityForDraft(draftId)?.resolution;
}
// "Subtitle di video" in Produksi akun: the profile of the draft's TikTok account burns subtitles into its videos.
export function subtitlesForDraft(draftId: string) {
  try {
    const value = readWorkspace(draftId);
    const draft = value?.draft;
    return !!draft && !!value.productionProfiles.find(item => item.accountId === draft.tiktokAccountId)?.subtitles;
  } catch { return false; }
}
// Each clip's spoken lines and their planned moments: the same plan the connector filmed (same brief and length).
export function speechForDraft(draftId: string, clipCount: number) {
  const brief = briefForDraft(draftId);
  const duration = durationForDraft(draftId);
  if (!brief || !duration) return undefined;
  const plan = buildScenes({ ...brief, voice: brief.voice === 'male' ? 'male' : 'female', cta: brief.cta ?? '' }, { duration, resolution: resolutionForDraft(draftId) === '360p' ? '360p' : '720p' });
  return plan.speech?.length === clipCount ? plan.speech : undefined;
}

// The owner's real photos for a culinary review: the product's first photo is the close-up, its second the outlet
// (banner); without a second one the profile's active content background is used as the outlet.
function foodInserts(draft: NonNullable<ReturnType<typeof readDraft>>): FoodInserts {
  const image = (id?: string) => { try { return id ? mediaImage(ADMIN_SPACE, id)?.bytes : undefined; } catch { return undefined; } };
  const photos = (() => { try { return draft.product ? productPhotos(ADMIN_SPACE, draft.product.id) : []; } catch { return []; } })();
  const background = (() => { try { return activeBackground(ADMIN_SPACE, draft.profileId ?? 'main'); } catch { return undefined; } })();
  return { product: image(photos[0]?.id), outlet: image(photos[1]?.id ?? background?.id) };
}

// Assembles the clips with the persona's edit style and queues the post for the draft's own schedule.
// Returns when the job is safely stored; the TikTok worker publishes it at the scheduled time.
// QC of a culinary review's shots (see lib/food-qc), asked by the connector before it delivers, so it can render a
// rejected shot again while the Flow project is still open. Shots replaced by the owner's photos are not judged.
// Without Gemini, or when Gemini fails, nothing is checked and the video goes on as before.
export async function qualityCheckJob(jobId: string, clips: { index: number; bytes: Buffer }[], ask?: QcAsk): Promise<QcResult> {
  const job = getConnectorJob(jobId);
  if (!job) throw new DeliveryError('not_found', 404);
  if (job.state !== 'claimed' && job.state !== 'running') throw new DeliveryError('job_not_claimed', 409);
  const draft = readDraft(job.draftId);
  if (!draft) throw new DeliveryError('draft_not_found', 404);
  const brief = briefForDraft(job.draftId);
  const food = foodPlan(brief, resolutionForDraft(job.draftId) === '360p' ? '360p' : '720p');
  const write: QcAsk | undefined = ask ?? (geminiConnected(ADMIN_SPACE) && !browserMode(ADMIN_SPACE)
    ? async request => (await geminiText(ADMIN_SPACE, { ...request, json: true, temperature: 0 })).text : undefined);
  // An ordinary video of a product with a photo: the product in the video must be the product in the photo.
  if (!food) {
    const photo = coverPhoto(draft.product?.id);
    if (!draft.product || !photo) return { checked: false, reason: 'no_product_photo' };
    if (!write) return { checked: false, reason: 'gemini_not_connected' };
    const worn = !!wornSlot(brief?.kind ?? '', draft.product.name, draft.product.knowledge);
    try {
      return await checkProductClips({ name: draft.product.name, look: productLook(draft.product.id), worn, photo: { mimeType: photo.mime, data: photo.bytes }, clips }, write);
    } catch (error) { return { checked: false, reason: error instanceof GeminiError ? error.code : 'qc_unavailable' }; }
  }
  if (!write) return { checked: false, reason: 'gemini_not_connected' };
  const inserts = foodInserts(draft);
  const skip = food.edit.shots.flatMap((shot, index) => shot.insert && inserts[shot.insert] ? [index] : []);
  const character = (() => { try { return activeCharacter(ADMIN_SPACE, draft.profileId ?? 'main'); } catch { return undefined; } })();
  const photo = character ? (() => { try { return characterImage(ADMIN_SPACE, character.id); } catch { return undefined; } })() : undefined;
  try {
    return await checkFoodClips({ look: brief?.characterLook ?? '', reference: photo ? { mimeType: photo.mime, data: photo.bytes } : undefined,
      shots: food.edit.shots, clips, skip }, write);
  } catch (error) { return { checked: false, reason: error instanceof GeminiError ? error.code : 'qc_unavailable' }; }
}

export type DeliverFinalUse = {
  slotId?: string | null; accountRef?: string | null; usedFallback?: boolean;
  // The billing the connector forwards with the clips; its used_*/account
  // fields name the account that really rendered when no explicit final
  // account is given. Stored allowlisted via recordBilling.
  billing?: unknown;
};

export async function deliverConnectorJob(jobId: string, clips: Clip[], qc?: QcSummary, finalUse?: DeliverFinalUse) {
  // Clips sent again after the job was marked interrupted: the video is already paid for, so it is taken back.
  if (getConnectorJob(jobId)?.error === 'render_interrupted') reviveInterruptedJob(jobId);
  const job = getConnectorJob(jobId);
  if (!job) throw new DeliveryError('not_found', 404);
  if (job.state !== 'claimed' && job.state !== 'running') throw new DeliveryError('job_not_claimed', 409);
  // A video is made of at most 4 clips (3 joins), a culinary review of 9 (one per shot).
  if (clips.length < 1 || clips.length > 9) throw new DeliveryError('invalid_clips', 422);
  const draft = readDraft(job.draftId);
  if (!draft) throw new DeliveryError('draft_not_found', 404);
  if (!draft.scheduledAt) throw new DeliveryError('draft_not_scheduled', 409);

  const plain = () => assembleVideo(clips.map(clip => new Blob([new Uint8Array(clip.bytes)], { type: 'video/mp4' })),
    editStyle(draft.brief.persona, draft.brief.tone).fade);
  // Review kuliner: the nine shots get the review's own edit (hook text, subtitles, banner, dissolves, backsound).
  // A connector that rendered the usual clips (not updated yet) or an edit that fails still gives a plain video.
  const food = foodPlan(briefForDraft(job.draftId), resolutionForDraft(job.draftId) === '360p' ? '360p' : '720p');
  let video: Buffer | Uint8Array;
  let duration = clips.reduce((sum, clip) => sum + clip.duration, 0);
  if (food && clips.length === food.clips) {
    try {
      const edited = await assembleFoodReview(clips.map(clip => clip.bytes), food.edit, foodInserts(draft));
      video = edited.video;
      duration = Math.ceil(edited.duration);
    } catch { video = await plain(); }
  } else {
    video = await plain();
    // Subtitles, when the profile asks for them. If anything goes wrong the video is posted without them.
    const speech = subtitlesForDraft(job.draftId) ? speechForDraft(job.draftId, clips.length) : undefined;
    if (speech) {
      try { video = await burnSubtitles(video, clips.map((clip, index) => ({ ...clip, speech: speech[index] }))); } catch {}
    }
  }
  // Ready long after its time: posted at the profile's next posting time instead of right now.
  const moved = moveLateDraft(job.draftId);
  const due = Date.parse(moved ?? draft.scheduledAt);
  // A culinary review whose shots still failed QC after the connector's retake is held for the owner: it is stored
  // with the reason and posted only when the owner says so ("Setujui & posting" in the PC status).
  // The same for an ordinary video whose product did not match its photo (Menu Produk) after the retake.
  const held = qc?.checked && qc.failed.length ? (food ? qcNote(qc) : productQcNote(qc)) : undefined;
  const caption = cleanCaption(draft.caption);
  if (!caption.trim() || caption.length > 2200) throw new DeliveryError('invalid_caption', 422);
  // The account that really rendered is recorded now, while the job is
  // still claimed/running: recordSlotUse validates it against the slot
  // constraint/fallback list and refuses to overwrite a terminal job, so a
  // render that switched accounts mid-way is audited truthfully. An invalid
  // final account never blocks delivery of the paid video; it is simply not
  // recorded over the heartbeat's account.
  let usedRecorded = false;
  if (finalUse?.billing !== undefined) recordBilling(jobId, finalUse.billing);
  const billing = finalUse?.billing && typeof finalUse.billing === 'object'
    ? finalUse.billing as { usedSlotId?: string; usedAccountRef?: string; account?: string; usedFallback?: boolean }
    : undefined;
  const finalSlotId = finalUse?.slotId ?? billing?.usedSlotId;
  const finalAccountRef = finalUse?.accountRef ?? billing?.usedAccountRef ?? billing?.account;
  if (finalSlotId || finalAccountRef) {
    usedRecorded = recordSlotUse(jobId, {
      slotId: finalSlotId, accountRef: finalAccountRef,
      usedFallback: finalUse?.usedFallback ?? billing?.usedFallback,
    });
  }
  const id = randomUUID();
  // An account signed in to a connector's Chrome window: the connector posts it there through TikTok Studio at `due`.
  const target = draft.tiktokAccountId ?? activeTikTokAccountId();
  if (isBrowserAccount(target)) {
    if (!enqueueDirectJob(id, target, caption, due, duration, Buffer.from(video), job.draftId, target, held)) throw new DeliveryError('schedule_conflict', 409);
    completeConnectorJob(jobId);
    return { id, due, duration, held: !!held, usedRecorded };
  }
  const creator = await directPostCreator(draft.tiktokAccountId).catch(() => undefined);
  if (!creator) throw new DeliveryError('creator_unavailable', 409);
  if (!creator.allowPrivate || duration > creator.maxDuration) throw new DeliveryError('creator_options_changed', 409);
  const stored = enqueueDirectJob(id, creator.account.accountId, caption, due, duration, Buffer.from(video),job.draftId,draft.tiktokAccountId, held);
  if (!stored) throw new DeliveryError('schedule_conflict', 409);
  completeConnectorJob(jobId);
  return { id, due, duration, held: !!held, usedRecorded };
}
