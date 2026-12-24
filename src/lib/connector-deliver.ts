import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { assembleVideo, extractVideoFrame } from './assemble-video';
import { renderLockedCover } from './cover-art';
import {
  beginConnectorDelivery, connectorLeaseTokenMatches, endConnectorDelivery,
  getConnectorJob, recordBilling, recordSlotUse, reviveInterruptedJob, verifyConnectorLease,
} from './connector-jobs';
import { editStyle } from './edit-style';
import { cleanCaption } from './content-caption';
import { maxTikTokVideoBytes } from './tiktok-video';
import { directPostCreator } from './tiktok-direct-post';
import { ensureDirectJobTables, insertDirectJobRow } from './tiktok-direct-queue';
import { flowAccountRevoked, readWorkspaceSlotState, tiktokAccountRevoked } from './revoked-accounts';
import { moveLateDraft } from './production-scheduler';
import { parseWorkspacePayload, workspaceSchema } from './workspace-data';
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
import { excludedAccountsFromTombstones, resolveTikTokDeliverTarget, type ExcludedAccountEntry } from './account-slots';
import { productKind, wornSlot } from '../../connector/product-lexicon.mjs';
import { CONNECTOR_BRIEF_VERSION, briefStateOf } from './connector-brief';
import { characterModeLine, composeKnowledge, isCharacterMode } from './kocu-adoption';
import { storyboardFirstFrame } from './storyboard-store';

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
    const data = parseWorkspacePayload(JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8')));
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

/**
 * The production workspace's authoritative revoked-account list for a
 * connector claim/report answer (hash tombstones only, never plaintext).
 * Undefined when the workspace cannot be read: the caller then omits the
 * field ("no news") instead of authoritatively clearing the connector's
 * exclusion list on a guess.
 */
export function productionExcludedAccounts(): ExcludedAccountEntry[] | undefined {
  try {
    const value = readWorkspace('');
    if (!value) return undefined;
    return excludedAccountsFromTombstones(value.accountSlotTombstones,
      (value.profiles ?? []).map(profile => profile.id));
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
    if(!profile){profile={accountId,videosPerDay:1,duration:(draft.brief.duration as FlowDuration),resolution:draft.brief.resolution??'360p',recommendedTimes:['19:00'],enabled:true};profiles.push(profile);}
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
function castFor(profile: { id?: string; voice?: string; characterName?: string; characterMode?: string; characterLock?: string } | undefined) {
  const made = (() => { try { return activeCharacter(ADMIN_SPACE, profile?.id ?? 'main'); } catch { return undefined; } })();
  // The profile's active background (Background konten) sets where the video is filmed: its written look goes into
  // every scene, and its photo is fetched by the connector (/api/connector/product-photo?kind=background) as a
  // reference image for Flow, so the place stays the same whatever product is filmed.
  const place = placeFor(profile);
  const settingLook = place && place.look.length >= 20 ? place.look : undefined;
  const background = place ? true : undefined;
  // A character made in Asiko has a photo: the connector fetches it (?kind=character) as Flow's reference of the face.
  const mode = isCharacterMode(profile?.characterMode) ? profile.characterMode : undefined;
  const characterMode = mode; const characterDirection = characterModeLine(mode, profile?.characterLock);
  if (made) return { voice: made.gender, character: made.name, characterLook: made.look, settingLook, background, characterPhoto: true, characterMode, characterDirection };
  return { voice: profile?.voice === 'male' ? 'male' : 'female', character: profile?.characterName || undefined, settingLook, background, characterMode, characterDirection };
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
    const image = place ? mediaImage(ADMIN_SPACE, place.id) : undefined; return image && !('unreadable' in image) ? image : undefined;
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
      ...castFor(profile), product: draft.product ? {name:draft.product.name,knowledge:composeKnowledge(draft.product.knowledge, draft.product.knowledgeFields),category:draft.product.category,
        // What the product looks like, read from its first photo in Menu Produk (lib/product-look): Flow never sees
        // that photo, only these words, so without them it shows a product of its own.
        ...(productLook(draft.product.id) ? { look: productLook(draft.product.id) } : {}),
        // The product has a photo: the connector fetches it (/api/connector/product-photo) as Flow's second reference.
        ...(hasProductPhoto(draft.product.id) ? { photo: true } : {})} : undefined,
      // What KIND of product (drink, food, fashion, service…) decides its words and actions; the draft id keeps the
      // template choices stable for this video and different from the next one (connector/product-lexicon.mjs).
      category: draft.product?.category || profile?.category, seed: `${draft.profileId ?? 'main'}|${draft.scheduledAt ?? ''}|${draftId}`,
      kind: productKind({ persona: draft.brief.persona, category: draft.product?.category || profile?.category,
        name: draft.product?.name ?? draft.brief.title, knowledge: draft.product?.knowledge }),
      // Review kuliner: the outlet's price, name and place, and the creator's dialect (connector/food-review.mjs).
      ...(draft.brief.persona === 'UMKM_OFFLINE' && draft.product?.food ? { food: draft.product.food, dialect: profile?.dialect } : {}),
      direction: draft.direction, ...scriptOptions(value),
      // Approved storyboard hook still becomes Flow's first frame (image-to-video).
      ...(storyboardFirstFrame(draftId) ? { storyboardFirstFrame: true } : {}) } : undefined;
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
  const target = value?.draft ? resolveTikTokDeliverTarget({
    accountSlots: value.accountSlots, accountSlotTombstones: value.accountSlotTombstones,
    businessProfileId: value.draft.profileId ?? 'main',
    businessProfileIds: (value.profiles ?? []).map(profile => profile.id),
    draftAccountRef: value.draft.tiktokAccountId,
    globalAccountRef: activeTikTokAccountId(),
  }) : undefined;
  const production = value?.draft && target?.ok && target.accountRef
    ? value.productionProfiles.find(item => item.accountId === target.accountRef) : undefined;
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
    const target = resolveTikTokDeliverTarget({
      accountSlots: value.accountSlots, accountSlotTombstones: value.accountSlotTombstones,
      businessProfileId: draft.profileId ?? 'main',
      businessProfileIds: (value.profiles ?? []).map(profile => profile.id),
      draftAccountRef: draft.tiktokAccountId,
      globalAccountRef: activeTikTokAccountId(),
    });
    const production = draft.qualityOverride || !target.ok || !target.accountRef
      ? undefined
      : value.productionProfiles.find(item => item.accountId === target.accountRef);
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
    if (!draft) return false;
  const target = resolveTikTokDeliverTarget({
    accountSlots: value.accountSlots, accountSlotTombstones: value.accountSlotTombstones,
    businessProfileId: draft.profileId ?? 'main',
    businessProfileIds: (value.profiles ?? []).map(profile => profile.id),
    draftAccountRef: draft.tiktokAccountId,
    globalAccountRef: activeTikTokAccountId(),
  });
  // Brief terkunci: subtitle default AKTIF; hanya pilihan eksplisit mati
  // (subtitles:false tersimpan) yang mematikannya.
  return !!target.ok && !!target.accountRef &&
    value.productionProfiles.find(item => item.accountId === target.accountRef)?.subtitles !== false;
  } catch { return false; }
}
// Each clip's spoken lines and their planned moments: the same plan the connector filmed (same brief and length).
export function planForDraft(draftId: string) {
  const brief = briefForDraft(draftId);
  const duration = durationForDraft(draftId);
  if (!brief || !duration) return undefined;
  return buildScenes({ ...brief, voice: brief.voice === 'male' ? 'male' : 'female', cta: brief.cta ?? '' },
    { duration, resolution: resolutionForDraft(draftId) === '720p' ? '720p' : '360p' });
}
export function speechForDraft(draftId: string, clipCount: number) {
  const plan = planForDraft(draftId);
  return plan?.speech?.length === clipCount ? plan.speech : undefined;
}

// The owner's real photos for a culinary review: the product's first photo is the close-up, its second the outlet
// (banner); without a second one the profile's active content background is used as the outlet.
function foodInserts(draft: NonNullable<ReturnType<typeof readDraft>>): FoodInserts {
  const image = (id?: string) => { try { const found = id ? mediaImage(ADMIN_SPACE, id) : undefined; return found && !('unreadable' in found) ? found.bytes : undefined; } catch { return undefined; } };
  const photos = (() => { try { return draft.product ? productPhotos(ADMIN_SPACE, draft.product.id) : []; } catch { return []; } })();
  const background = (() => { try { return activeBackground(ADMIN_SPACE, draft.profileId ?? 'main'); } catch { return undefined; } })();
  return { product: image(photos[0]?.id), outlet: image(photos[1]?.id ?? background?.id) };
}

// Assembles the clips with the persona's edit style and queues the post for the draft's own schedule.
// Returns when the job is safely stored; the TikTok worker publishes it at the scheduled time.
// QC of a culinary review's shots (see lib/food-qc), asked by the connector before it delivers, so it can render a
// rejected shot again while the Flow project is still open. Shots replaced by the owner's photos are not judged.
// Without Gemini, or when Gemini fails, nothing is checked and the video goes on as before.
export async function qualityCheckJob(jobId: string, clips: { index: number; bytes: Buffer }[], ask?: QcAsk,
  leaseToken?: string | null): Promise<QcResult> {
  const job = getConnectorJob(jobId);
  if (!job) throw new DeliveryError('not_found', 404);
  if (job.state !== 'claimed' && job.state !== 'running') throw new DeliveryError('job_not_claimed', 409);
  // When the caller presents a lease token (the connector QC route), only
  // the current lease owner may have its clips judged/retaken.
  if (leaseToken !== undefined && !verifyConnectorLease(jobId, leaseToken)) {
    throw new DeliveryError('lease_lost', 409);
  }
  const draft = readDraft(job.draftId);
  if (!draft) throw new DeliveryError('draft_not_found', 404);
  const brief = briefForDraft(job.draftId);
  const food = foodPlan(brief, resolutionForDraft(job.draftId) === '720p' ? '720p' : '360p');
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
  // The lease token of the delivering claim. Present (even null) on every
  // connector delivery: only the current lease owner may deliver, and only
  // one delivery of the job runs at a time.
  leaseToken?: string | null;
  // The billing the connector forwards with the clips; its used_*/account
  // fields name the account that really rendered when no explicit final
  // account is given. Stored allowlisted via recordBilling.
  billing?: unknown;
  // Lane azka: baris VO per clip (Groq/template) untuk subtitle dibakar
  // dan hook untuk cover. Hanya worker azka server-side yang mengisi.
  speechLines?: string[];
  hookLine?: string;
};

export async function deliverConnectorJob(jobId: string, clips: Clip[], qc?: QcSummary, finalUse?: DeliverFinalUse) {
  const guard = finalUse && 'leaseToken' in finalUse ? { leaseToken: finalUse.leaseToken ?? null } : undefined;
  // A delivery repeated after it already succeeded (the answer was lost) is
  // idempotent for the owner that delivered it: same post, no second enqueue.
  const before = getConnectorJob(jobId);
  if (before?.state === 'done' && guard && connectorLeaseTokenMatches(jobId, guard.leaseToken)) {
    return { id: jobId, due: 0, duration: before.duration, held: false, usedRecorded: true,
      alreadyDelivered: true, completed: true };
  }
  // Clips sent again after the job was marked interrupted: the video is already paid for, so it is taken back
  // from the connector whose claim was interrupted (its token still matches).
  if (before?.error === 'render_interrupted') reviveInterruptedJob(jobId, Date.now(), guard);
  const job = getConnectorJob(jobId);
  if (!job) throw new DeliveryError('not_found', 404);
  if (job.state !== 'claimed' && job.state !== 'running') throw new DeliveryError('job_not_claimed', 409);
  // Claim the delivery atomically before assembling anything: a previous
  // owner (reclaimed) and a concurrent second delivery are both refused.
  if (guard) {
    const begun = beginConnectorDelivery(jobId, guard);
    if (begun === 'lease_lost') throw new DeliveryError('lease_lost', 409);
    if (begun === 'busy') throw new DeliveryError('delivery_in_progress', 409);
  }
  try {
    return await deliverClaimedJob(jobId, job, clips, qc, finalUse, guard);
  } catch (error) {
    if (guard) endConnectorDelivery(jobId, guard);
    throw error;
  }
}

async function deliverClaimedJob(jobId: string, job: NonNullable<ReturnType<typeof getConnectorJob>>,
  clips: Clip[], qc: QcSummary | undefined, finalUse: DeliverFinalUse | undefined,
  guard: { leaseToken: string | null } | undefined) {
  // A video is made of at most 4 clips (3 joins), a culinary review of 9 (one per shot).
  if (clips.length < 1 || clips.length > 9) throw new DeliveryError('invalid_clips', 422);
  const workspace = readWorkspace(job.draftId);
  const draft = workspace?.draft;
  if (!draft) throw new DeliveryError('draft_not_found', 404);
  if (!draft.scheduledAt) throw new DeliveryError('draft_not_scheduled', 409);
  // The posting target is the draft business profile's ACTIVE TikTok slot
  // when one is stored — not the account the draft was made for and not the
  // global active account. A revoked active slot, or no usable slot with a
  // revoked draft target, refuses delivery before anything is assembled or
  // enqueued: the video is never silently re-aimed at another account.
  const target = resolveTikTokDeliverTarget({
    accountSlots: workspace?.accountSlots,
    accountSlotTombstones: workspace?.accountSlotTombstones,
    businessProfileId: draft.profileId ?? 'main',
    businessProfileIds: (workspace?.profiles ?? []).map(profile => profile.id),
    draftAccountRef: draft.tiktokAccountId,
    globalAccountRef: activeTikTokAccountId(),
  });
  if (!target.ok) throw new DeliveryError(target.code, 409);

  const clipBlobs = clips.map(clip => new Blob([new Uint8Array(clip.bytes)], { type: 'video/mp4' }));
  const plain = () => assembleVideo(clipBlobs, editStyle(draft.brief.persona, draft.brief.tone).fade);
  // Brief terkunci: 5 scene digenerate 4 detik dipotong ke finalnya,
  // thumbnail krem arch dari frame hasil video (scene try-on) dimasukkan
  // 0,1 detik di awal dan disimpan sebagai cover TikTok yang sama.
  const plan = planForDraft(job.draftId);
  const locked = !!plan?.lockedBrief && clips.length === plan.scenes.length;
  let lockedCover: Buffer | undefined;
  // Review kuliner: the nine shots get the review's own edit (hook text, subtitles, banner, dissolves, backsound).
  // A connector that rendered the usual clips (not updated yet) or an edit that fails still gives a plain video.
  const food = foodPlan(briefForDraft(job.draftId), resolutionForDraft(job.draftId) === '720p' ? '720p' : '360p');
  let video: Buffer | Uint8Array;
  let duration = clips.reduce((sum, clip) => sum + clip.duration, 0);
  if (food && clips.length === food.clips) {
    try {
      const edited = await assembleFoodReview(clips.map(clip => clip.bytes), food.edit, foodInserts(draft));
      video = edited.video;
      duration = Math.ceil(edited.duration);
    } catch { video = await plain(); }
  } else if (job.renderMachine === 'azka') {
    // Lane azka (keputusan Cak 2026-12-25): final minimal 15 detik
    // 720p; total di bawah itu ditolak QC sistem sebelum posting.
    if (duration < 15) throw new DeliveryError('azka_duration_below_15', 422);
    const frame = await extractVideoFrame(clipBlobs[1] ?? clipBlobs[0], 0.5);
    const cover = await renderLockedCover(frame, { title: draft.product?.name ?? draft.brief.title });
    lockedCover = cover.bytes;
    video = await assembleVideo(clipBlobs, 0, { cover, thumbnailSeconds: 0.1 });
    duration = Math.ceil(duration + 0.1);
    const lines = finalUse?.speechLines;
    if (!lines || lines.length !== clips.length) throw new DeliveryError('subtitle_failed', 503);
    try {
      video = await burnSubtitles(video, clips.map((clip, index) => ({
        ...clip,
        speech: [{ start: 0.15, end: Math.max(0.95, clip.duration - 0.4), text: lines[index] }],
      })), { initialOffset: 0.1, loudnorm: true });
    } catch { throw new DeliveryError('subtitle_failed', 503); }
  } else if (locked && plan) {
    const frame = await extractVideoFrame(clipBlobs[1] ?? clipBlobs[0], 0.5);
    const cover = await renderLockedCover(frame, { title: draft.product?.name ?? draft.brief.title });
    lockedCover = cover.bytes;
    video = await assembleVideo(clipBlobs, 0, {
      trimSeconds: plan.scenes.map(scene => scene.finalDuration ?? scene.duration),
      cover, thumbnailSeconds: plan.thumbnailSeconds ?? 0.1,
    });
    duration = Math.ceil((plan.duration ?? duration) + (plan.thumbnailSeconds ?? 0.1));
    const speech = subtitlesForDraft(job.draftId) ? speechForDraft(job.draftId, clips.length) : undefined;
    if (subtitlesForDraft(job.draftId) && !speech)
      throw new DeliveryError('subtitle_failed', 503);
    if (speech) {
      try {
        video = await burnSubtitles(video, clips.map((clip, index) => ({
          ...clip, duration: plan.scenes[index].finalDuration ?? clip.duration, speech: speech[index],
        })), { initialOffset: plan.thumbnailSeconds ?? 0.1 });
      } catch { throw new DeliveryError('subtitle_failed', 503); }
    }
  } else {
    video = await plain();
    // Subtitles default aktif (brief terkunci), mati hanya bila eksplisit
    // dimatikan di profil. A burn failure retries the delivery with the
    // paid clips kept pending — never a silent subtitle-less post.
    const speech = subtitlesForDraft(job.draftId) ? speechForDraft(job.draftId, clips.length) : undefined;
    if (speech) {
      try { video = await burnSubtitles(video, clips.map((clip, index) => ({ ...clip, speech: speech[index] }))); }
      catch { throw new DeliveryError('subtitle_failed', 503); }
    }
  }
  // Ready long after its time: posted at the profile's next posting time instead of right now.
  const moved = moveLateDraft(job.draftId);
  // Assemble took time: the draft, its caption/schedule, and the posting
  // target are read again now, not trusted from before the assemble. A
  // slot revoked or switched meanwhile is decided here, and once more
  // atomically in finalizeDelivery right before the enqueue.
  const fresh = readWorkspace(job.draftId);
  const freshDraft = fresh?.draft;
  if (!freshDraft) throw new DeliveryError('draft_not_found', 404);
  const due = Date.parse(moved ?? freshDraft.scheduledAt ?? draft.scheduledAt!);
  const globalAccountRef = activeTikTokAccountId();
  const freshTarget = resolveTikTokDeliverTarget({
    accountSlots: fresh?.accountSlots,
    accountSlotTombstones: fresh?.accountSlotTombstones,
    businessProfileId: freshDraft.profileId ?? 'main',
    businessProfileIds: (fresh?.profiles ?? []).map(profile => profile.id),
    draftAccountRef: freshDraft.tiktokAccountId,
    globalAccountRef,
  });
  if (!freshTarget.ok) throw new DeliveryError(freshTarget.code, 409);
  // A culinary review whose shots still failed QC after the connector's retake is held for the owner: it is stored
  // with the reason and posted only when the owner says so ("Setujui & posting" in the PC status).
  // The same for an ordinary video whose product did not match its photo (Menu Produk) after the retake.
  // Anti-glitch gate: a product/food video is never silently posted when QC failed OR
  // could not verify it (Gemini unavailable, legacy connector sent no QC). It is held
  // for owner review with the reason instead.
  const qcRequired = !!food || !!(draft.product && hasProductPhoto(draft.product.id));
  const briefState = briefStateOf({ briefVersion: job.renderBrief, release: job.renderRelease });
  const provenance = `Render: ${job.renderMachine ?? 'mesin tidak tercatat'} · connector rilis ${job.renderRelease ?? 'tidak tercatat'}${job.renderHash ? ` (hash ${job.renderHash})` : ''} · brief ${job.renderBrief ?? 'tidak tercatat'} (${briefState === 'active' ? 'brief terbaru' : briefState === 'outdated' ? 'bukan brief terbaru ' + CONNECTOR_BRIEF_VERSION : 'tidak bisa diklaim brief terbaru'}).`;
  const held = qc?.checked && qc.failed.length ? ((food ? qcNote(qc) : productQcNote(qc)) + ' ' + provenance).slice(0, 600)
    : qcRequired && !qc?.checked ? (`QC produk belum terverifikasi, video ditahan untuk dicek pemilik sebelum posting. Detail close-up produk, try-on/coba produk, detail produk, dan CTA tidak terverifikasi dari QC ini. ` + provenance).slice(0, 600) : undefined;
  const caption = cleanCaption(freshDraft.caption);
  if (!caption.trim() || caption.length > 2200) throw new DeliveryError('invalid_caption', 422);
  // The account that really rendered is recorded now, while the job is
  // still claimed/running: recordSlotUse validates it against the slot
  // constraint/fallback list and refuses to overwrite a terminal job, so a
  // render that switched accounts mid-way is audited truthfully. An invalid
  // final account never blocks delivery of the paid video; it is simply not
  // recorded over the heartbeat's account.
  let usedRecorded = false;
  if (finalUse?.billing !== undefined) recordBilling(jobId, finalUse.billing, guard);
  const billing = finalUse?.billing && typeof finalUse.billing === 'object'
    ? finalUse.billing as { usedSlotId?: string; usedAccountRef?: string; account?: string; usedFallback?: boolean }
    : undefined;
  const finalSlotId = finalUse?.slotId ?? billing?.usedSlotId;
  const finalAccountRef = finalUse?.accountRef ?? billing?.usedAccountRef ?? billing?.account;
  if (finalSlotId || finalAccountRef) {
    usedRecorded = recordSlotUse(jobId, {
      slotId: finalSlotId, accountRef: finalAccountRef,
      usedFallback: finalUse?.usedFallback ?? billing?.usedFallback,
    }, guard);
  }
  // The post's id IS the connector job's id, and the enqueue is atomic
  // with the lease/tombstone re-check and the job completion
  // (finalizeDelivery): a revoke or lease loss during assemble can no
  // longer leave a scheduled post behind.
  const id = jobId;
  const accountRef = freshTarget.accountRef;
  const finalize = (directAccount: string) => finalizeDelivery({
    jobId, draftId: job.draftId, guard, globalAccountRef,
    expectedAccountRef: accountRef, directAccount, caption, due, duration,
    video: Buffer.from(video), held, cover: lockedCover,
    flowAccountRefs: [finalAccountRef, billing?.account],
  });
  // An account signed in to a connector's Chrome window: the connector posts it there through TikTok Studio at `due`.
  if (isBrowserAccount(accountRef)) {
    finalize(accountRef);
    return { id, due, duration, held: !!held, usedRecorded, completed: true };
  }
  const creator = await directPostCreator(accountRef).catch(() => undefined);
  if (!creator) throw new DeliveryError('creator_unavailable', 409);
  if (!creator.allowPrivate || duration > creator.maxDuration) throw new DeliveryError('creator_options_changed', 409);
  finalize(creator.account.accountId);
  return { id, due, duration, held: !!held, usedRecorded, completed: true };
}

/**
 * The last step of a delivery, in ONE SQLite transaction on the shared
 * database (workspace + connector_job + direct_job live in the same
 * file): re-verify the lease, the job state, the draft, the posting
 * target and every tombstone, complete the render job, and enqueue the
 * post. BEGIN IMMEDIATE takes the write lock first, so a revocation
 * cannot interleave: if its tombstone/job update committed before this
 * transaction, it is seen here and nothing is enqueued (the job fails
 * for review and any direct row is parked in review, never scheduled);
 * if this transaction commits first, the revocation's own direct-job
 * update parks the just-enqueued post in review afterwards. A target
 * that merely changed (slot switched, not revoked) refuses retryably so
 * the connector re-delivers against the new target instead of posting
 * to the stale one.
 */
function finalizeDelivery(input: {
  jobId: string; draftId: string;
  guard: { leaseToken: string | null } | undefined;
  globalAccountRef?: string;
  expectedAccountRef?: string; directAccount: string;
  caption: string; due: number; duration: number; video: Buffer; cover?: Buffer;
  held?: string; flowAccountRefs: (string | null | undefined)[];
}) {
  const path = process.env.ASKO_DB_PATH;
  if (!path || !isAbsolute(path)) throw new DeliveryError('workspace_unavailable', 503);
  const db = new DatabaseSync(path);
  const now = Date.now();
  try {
    db.exec('PRAGMA busy_timeout=5000');
    ensureDirectJobTables(db);
    db.exec('BEGIN IMMEDIATE');
    const parkDirect = () => {
      const changed = db.prepare(`UPDATE direct_job SET state='review', lease_token=NULL
        WHERE id=? AND state IN ('scheduled','posting','sending','processing')`)
        .run(input.jobId).changes === 1;
      if (changed) db.prepare('INSERT OR REPLACE INTO direct_job_error VALUES(?,?,?)')
        .run(input.jobId, 'account_slot_revoked', null);
    };
    const failJob = (code: string) => {
      db.prepare(`UPDATE connector_job SET state='failed', finished_at=?,
        claim_expires=NULL, lease_token=NULL, lease_owner=NULL,
        delivery_started_at=NULL, slot_wait_since=NULL
        WHERE id=? AND state IN ('claimed','running')`).run(now, input.jobId);
      db.prepare('INSERT OR REPLACE INTO connector_job_error VALUES(?,?)')
        .run(input.jobId, code);
      parkDirect();
    };
    try {
      const row = db.prepare(`SELECT j.state, j.lease_token, j.claim_expires,
          j.slot_account_ref, j.used_account_ref, e.code AS error_code
        FROM connector_job j LEFT JOIN connector_job_error e ON e.id=j.id
        WHERE j.id=?`).get(input.jobId) as {
          state: string; lease_token: string | null; claim_expires: number | null;
          slot_account_ref: string | null; used_account_ref: string | null;
          error_code: string | null } | undefined;
      if (!row) throw new DeliveryError('not_found', 404);
      // Idempotent repeat by the owner that already delivered it.
      if (row.state === 'done' && input.guard &&
          row.lease_token && row.lease_token === input.guard.leaseToken) {
        db.exec('COMMIT');
        return;
      }
      if (row.state !== 'claimed' && row.state !== 'running') {
        // A stale delivery arriving after the job already completed under
        // another owner must not touch that owner's direct post: refusing
        // the wrong token is all that happens here.
        if (row.state === 'done') {
          throw new DeliveryError('lease_lost', 409);
        }
        // Revoke/sweep won during assemble: no enqueue, and a direct row
        // from any earlier attempt is parked in review, never scheduled.
        parkDirect();
        db.exec('COMMIT');
        throw new DeliveryError(
          row.error_code === 'account_slot_revoked' ? 'account_slot_revoked' : 'lease_lost', 409);
      }
      if (input.guard && (typeof input.guard.leaseToken !== 'string' ||
          !input.guard.leaseToken || row.lease_token !== input.guard.leaseToken ||
          (row.claim_expires ?? 0) <= now)) {
        throw new DeliveryError('lease_lost', 409);
      }
      const state = readWorkspaceSlotState(db);
      if (!state) throw new DeliveryError('workspace_unavailable', 503);
      const draft = state.drafts.find(item => item.id === input.draftId);
      if (!draft) {
        failJob('draft_not_found');
        db.exec('COMMIT');
        throw new DeliveryError('draft_not_found', 404);
      }
      const target = resolveTikTokDeliverTarget({
        accountSlots: state.accountSlots,
        accountSlotTombstones: state.accountSlotTombstones,
        businessProfileId: draft.profileId ?? 'main',
        businessProfileIds: state.businessProfileIds,
        draftAccountRef: draft.tiktokAccountId,
        globalAccountRef: input.globalAccountRef,
      });
      const flowRevoked = [row.slot_account_ref, row.used_account_ref,
        ...input.flowAccountRefs].some(accountRef =>
          flowAccountRevoked(state, accountRef));
      const tiktokRevoked = tiktokAccountRevoked(state, input.expectedAccountRef) ||
        tiktokAccountRevoked(state, input.directAccount);
      if (!target.ok || flowRevoked || tiktokRevoked) {
        failJob('account_slot_revoked');
        db.exec('COMMIT');
        throw new DeliveryError(
          !target.ok ? target.code : 'account_slot_revoked', 409);
      }
      if (target.accountRef !== input.expectedAccountRef) {
        throw new DeliveryError('delivery_target_changed', 409);
      }
      const completed = db.prepare(`UPDATE connector_job SET state='done',
          finished_at=?, claim_expires=NULL, delivery_started_at=NULL
        WHERE id=? AND state IN ('claimed','running')
          ${input.guard ? 'AND lease_token IS NOT NULL AND lease_token=? AND claim_expires>?' : ''}`)
        .run(now, input.jobId,
          ...(input.guard ? [input.guard.leaseToken ?? '', now] : [])).changes === 1;
      if (!completed) throw new DeliveryError('lease_lost', 409);
      const inserted = insertDirectJobRow(db, input.jobId, input.directAccount,
        input.caption, input.due, input.duration, input.video, input.draftId,
        input.expectedAccountRef, input.held, draft.profileId ?? 'main', input.cover);
      if (!inserted) {
        // A direct row already exists for this job. Only a row that will
        // actually post (scheduled/in flight/published, same account) is
        // an idempotent repeat; a row parked in review must not be
        // reported as a completed delivery with nothing scheduled.
        const existing = db.prepare(
          'SELECT state, account FROM direct_job WHERE id=?')
          .get(input.jobId) as { state: string; account: string } | undefined;
        const postable = existing && existing.account === input.directAccount &&
          ['scheduled', 'posting', 'sending', 'processing',
            'PUBLISH_COMPLETE', 'TIKTOK_SCHEDULED'].includes(existing.state);
        if (!postable) throw new DeliveryError('delivery_direct_review', 409);
      }
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* already committed */ }
      throw error;
    }
  } finally { db.close(); }
}
