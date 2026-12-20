import { z } from 'zod';
import { isShop, shopHost } from './catalog';
import { personaCTAs } from './domain';
import { plans } from './plans';
import { dialectIds } from './food';
import { accountSlotSchema, revokedAccountTombstone, slotIssues } from './account-slots';

export function safeTarget(target: string, persona: string) {
  if (!target) return true;
  try {
    const url = new URL(target);
    return url.protocol === 'https:' && !url.username && !url.password &&
      (!isShop(persona) || shopHost(url.hostname));
  } catch {
    return false;
  }
}

const required = (max: number) => z.string().trim().min(1).max(max);
const persona = z.enum(['SELLER','AFFILIATOR','SERVICE','UMKM_OFFLINE']);
const profileId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);
const profileFields = z.object({
  name: required(80), persona, category: z.string().max(80),
  address: z.string().max(200), hours: z.string().max(100),
  // Who speaks in this account's videos. Follows the character: a woman or a man, never a separate switch.
  voice: z.enum(['female','male']).optional(),
  // Karakter (Pro and Business): the Flow character every video refers to by name. Empty uses the default cast.
  characterName: z.string().trim().max(60).optional(),
  // Character Studio per profil (adopsi KOCu): Tanpa Wajah / Tangan Saja / Model In Frame.
  characterMode: z.enum(['faceless','hands','model']).optional(),
  // Character Lock: ciri karakter yang sama di semua scene (wajah/hijab/pakaian/nada).
  characterLock: z.string().trim().max(300).optional(),
  // How the creator speaks in a culinary review (Review kuliner): e.g. medhok Jawa Timuran. Absent is relaxed Indonesian.
  dialect: z.enum(dialectIds).optional(),
});
// A culinary profile may be a food creator reviewing many outlets: each product then carries its own outlet and place.
const outletComplete = (item: { persona: string; category: string; address: string; hours: string }) => item.persona !== 'UMKM_OFFLINE' ||
  !!(item.category.trim() && (/kuliner/i.test(item.category) || (item.address.trim() && item.hours.trim())));
const profile = profileFields.refine(outletComplete);
// A business profile: its own persona and TikTok account; briefs and products carry its id (see lib/profiles).
// Canonical TikTok username (lowercase, no @): the stable key that locks a business profile, its TikTok
// account and its production profile together even when the account id is an OAuth open_id in one place
// and browser:<username> in another.
export const tiktokUsername = z.string().regex(/^[a-z0-9_.]{2,24}$/);
const businessProfile = profileFields.extend({ id: profileId, tiktokAccountId: z.string().min(1).max(200).optional(), tiktokUsername: tiktokUsername.optional() }).refine(outletComplete);
const product = z.object({
  id: z.uuid(), persona, category: z.string().max(80), name: required(100),
  knowledge: required(1500), target: z.string().max(500), shopId: z.string().max(40),
  weight: z.number().int().min(0).max(100), profileId: profileId.optional(),
  // Product Knowledge terstruktur (adopsi KOCu); knowledge bebas tetap sumber lama.
  knowledgeFields: z.object({
    priceText: z.string().trim().max(80).optional(), benefits: z.string().trim().max(300).optional(),
    audience: z.string().trim().max(200).optional(), advantages: z.string().trim().max(300).optional(),
    variants: z.string().trim().max(200).optional(), stockNote: z.string().trim().max(120).optional(),
    serviceArea: z.string().trim().max(120).optional(), serviceHours: z.string().trim().max(80).optional(),
  }).optional(),
  // Review kuliner (UMKM offline, Kuliner): the outlet's real price, name and place, said and shown in the video.
  food: z.object({
    price: z.number().int().min(1).max(999_999_999), outlet: required(60), location: required(60),
    highlight: z.string().trim().max(80).optional(), order: z.string().trim().max(100).optional(),
  }).optional(),
}).refine(item => safeTarget(item.target,item.persona) &&
  (!isShop(item.persona) || /^\d*$/.test(item.shopId)));
const brief = z.object({
  title: required(100), persona, goal: required(200), audience: required(200), tone: required(100),
  duration: z.enum(['8','10','15','20','25','30']),
  // Video resolution in Flow. Optional so briefs saved before it existed still load; they are 720p.
  resolution: z.enum(['360p','720p']).optional(), restrictions: required(300), cadence: required(150), cta: required(80),
}).refine(item => personaCTAs[item.persona].includes(item.cta));
const draft = z.object({
  id: z.uuid(), brief, caption: required(1820), scheduledAt: z.iso.datetime().optional(),
  // The TikTok account this video is produced for. Optional so drafts saved before multi-account support still load.
  tiktokAccountId: z.string().min(1).max(200).optional(),
  // The business profile this video belongs to. Absent on drafts saved before profiles: they belong to "main".
  profileId: profileId.optional(),
  // Creative direction written by the AI copywriter for this video: Indonesian spoken lines and product facts.
  direction: z.object({
    lines: z.array(z.string().trim().min(1).max(160)).max(8),
    product_notes: z.string().trim().max(300),
  }).optional(),
  product: product.optional(), automatedAt: z.number().int().nonnegative().max(8.64e15).optional(), trend: z.boolean().optional(),
  // True once duration/resolution were changed for this video alone; otherwise they follow the profile's production settings.
  qualityOverride: z.boolean().optional(),
}).refine(item => (!item.product || item.product.persona === item.brief.persona) &&
  (item.automatedAt === undefined || !!item.scheduledAt));
export const productionProfile = z.object({
  accountId: z.string().min(1).max(200),
  // Locked binding to the business profile this production setting belongs to (see lib/profiles
  // syncTikTokBindings). Absent on settings saved before the binding existed; migrated only on proof.
  businessProfileId: profileId.optional(), tiktokUsername: tiktokUsername.optional(),
  videosPerDay: z.union([z.literal(1), z.literal(3), z.literal(5), z.literal(10)]),
  duration: z.enum(['8','10','15','20','25','30']), resolution: z.enum(['360p','720p']),
  recommendedTimes: z.array(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)).min(1).max(10), enabled: z.boolean(),
  // Yellow cart: post through TikTok Shop with the product's anchor (public), using this connected Shop creator.
  shopAnchor: z.boolean().optional(), shopCreatorId: z.string().min(1).max(200).optional(),
  // Autopilot: Asiko writes and schedules this account's videos every day by itself (see lib/autopilot).
  autopilot: z.boolean().optional(),
  // Who may watch a video posted through a connector's Chrome window (TikTok Studio). Absent means everyone.
  browserPrivacy: z.enum(['public','friends','private']).optional(),
  // Subtitles burned into the video (lib/video-subtitles): Poppins, above TikTok's caption area. Absent means off.
  subtitles: z.boolean().optional(),
  // How the presenter calls the viewer in the call to action ("Cek keranjang kuning, Bun!"). Absent: Asiko picks it
  // from the product and its audience; 'none': no greeting.
  greeting: z.enum(['none','Kak','Bun','Sis','Guys','Bestie','Bang','Gan']).optional(),
  // Videos of 15 s and longer end with a question for the comments. Absent means on.
  commentAsk: z.boolean().optional(),
  // Storyboard per scene before Flow video credits are spent: 'auto' unlocks
  // when every scene still passes QC, 'owner' also needs owner approval per
  // scene, 'off' keeps the legacy direct render. Absent means 'auto'.
  storyboardMode: z.enum(['auto','owner','off']).optional(),
});

export const workspaceSchema = z.object({
  // The plan's own quota is checked when a workspace is saved; this is only the largest any plan allows.
  profile, drafts: z.array(draft).max(Math.max(...plans.map(plan => plan.videos))),
  // Subscription is a workspace-level setting (not a TikTok account setting). Existing workspaces default to Free.
  plan: z.enum(['FREE','BASIC','PRO','BUSINESS']).default('FREE'),
  production: z.object({
    videosPerDay: z.number().int().min(1).max(50),
    recommendedTimes: z.array(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)).min(1).max(12),
    enabled: z.boolean(),
  }).optional(),
  productionProfiles: z.array(productionProfile).max(20).optional(),
  // One-time locked-default migration (2026-12-20): existing 720p
  // production profiles move to the locked 360p default once; after
  // that an explicit 720p choice is respected again.
  resolutionDefault360Applied: z.boolean().optional(),
  flowAccounts: z.array(z.object({
    email: z.email().max(254).toLowerCase(),
    credits: z.number().int().min(0).max(1_000_000),
    updatedAt: z.iso.datetime(),
    sessionId: z.enum(['A','B']).optional(),
    status: z.enum(['CONNECTED','REAUTH_REQUIRED','UNAVAILABLE']).optional(),
  })).max(100).optional(),
  // Multi-account slot metadata (see lib/account-slots). Optional so workspaces saved before slots existed still
  // load; their flowAccounts/profiles are presented as slots by slotsOf(). No cookie/session value is stored here.
  accountSlots: z.array(accountSlotSchema).max(500).optional(),
  // Legacy slot ids the user revoked, so read migration never resurrects them.
  accountSlotTombstones: z.array(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:_-]{0,159}$/)).max(500).optional(),
  affiliate: z.string().regex(/^ASKO[A-F0-9]{8}$/).optional(), products: z.array(product).max(300).optional(),
  profiles: z.array(businessProfile).min(1).max(Math.max(...plans.map(plan => plan.profiles))).optional(), activeProfileId: profileId.optional(),
}).superRefine((workspace, ctx) => {
  const profileIds = (workspace.profiles ?? []).map(item => item.id);
  if (new Set(profileIds).size !== profileIds.length) ctx.addIssue({code:'custom', path:['profiles'], message:'Profil duplikat.'});
  const ids = [workspace.drafts, workspace.products ?? []];
  const emails = (workspace.flowAccounts ?? []).map(account => account.email);
  // A posting slot belongs to one TikTok account/profile: Diana and ASIKO may
  // both post at 09.00. Only the same account (or same profile when unlinked)
  // at the same minute is a real duplicate; a global check made the brief
  // form fail with an unexplained save error when another profile held it.
  const slots = workspace.drafts.flatMap(item => item.scheduledAt
    ? [`${item.tiktokAccountId ?? item.profileId ?? 'main'}:${Math.floor(Date.parse(item.scheduledAt) / 60000)}`] : []);
  if (new Set(emails).size !== emails.length) ctx.addIssue({code:'custom', path:['flowAccounts'], message:'Akun Flow duplikat.'});
  if (new Set(slots).size !== slots.length || ids.some(items => new Set(items.map(item => item.id)).size !== items.length)) {
    ctx.addIssue({code:'custom', message:'ID atau slot jadwal duplikat.'});
  }
  for (const message of slotIssues(workspace.accountSlots ?? [])) {
    ctx.addIssue({code:'custom', path:['accountSlots'], message});
  }
});

export type WorkspaceData = z.input<typeof workspaceSchema>;

/**
 * Removes slot metadata and revocation tombstones from a workspace payload,
 * leaving everything an older server understands. Used for a deliberate
 * downgrade (after flag-off reconcile) and as the tolerant-read fallback
 * below. Note this is lossy by design: stripped tombstones no longer stop a
 * revoked legacy account from being presented again, so a downgrade must
 * only happen once the operator accepts that (or restores a backup).
 */
export function stripSlotFields<T extends Record<string, unknown>>(data: T): T {
  const copy = { ...data };
  delete copy.accountSlots;
  delete copy.accountSlotTombstones;
  return copy;
}

/**
 * Tolerant workspace reader for stored payloads across versions:
 * - old payload (no slot fields): parses as-is, slots are presented by
 *   read migration;
 * - new payload (slot fields, possibly a newer slot shape this build does
 *   not know): if the slot metadata alone makes the schema fail, it is
 *   stripped and the core workspace still loads instead of the whole
 *   workspace becoming unreadable after a downgrade;
 * - genuinely corrupt core data: still rejected (throws / returns null).
 */
export function migrateResolutionDefault360(data: WorkspaceData): WorkspaceData {
  if (data.resolutionDefault360Applied) return data;
  return { ...data, resolutionDefault360Applied: true,
    productionProfiles: (data.productionProfiles ?? []).map(profile =>
      profile.resolution === '720p' ? { ...profile, resolution: '360p' as const } : profile) };
}
export function parseWorkspacePayload(value: unknown): WorkspaceData {
  const parsed = workspaceSchema.safeParse(value);
  if (parsed.success) return migrateResolutionDefault360(parsed.data);
  if (value && typeof value === 'object'
    && ('accountSlots' in value || 'accountSlotTombstones' in value)) {
    const stripped = workspaceSchema.safeParse(
      stripSlotFields(value as Record<string, unknown>));
    if (stripped.success) return migrateResolutionDefault360(stripped.data);
  }
  throw parsed.error;
}

export function tryParseWorkspacePayload(value: unknown): WorkspaceData | null {
  try { return parseWorkspacePayload(value); } catch { return null; }
}

/**
 * A whole-workspace save must not aim content back at a revoked account
 * (review PR #59, Tinggi 2): drafts and business profiles pointing at a
 * tombstoned TikTok account are parked/unlinked, and tombstoned Flow
 * accounts leave the legacy pool, exactly as revoking the slot cleaned
 * them. Deliberate re-binding goes through the account-slots API, which
 * clears the way explicitly; a PUT never resurrects silently. Tombstones
 * are the stored server-owned list; without them nothing changes.
 */
export function cleanRevokedTargets(
  data: WorkspaceData,
  tombstones: readonly string[] | undefined,
): { data: WorkspaceData; draftsParked: number; profilesUnlinked: number; flowAccountsRemoved: number } {
  const result = { data, draftsParked: 0, profilesUnlinked: 0, flowAccountsRemoved: 0 };
  if (!tombstones?.length) return result;
  const dead = new Set(tombstones);
  let next = data;
  if (data.flowAccounts?.length) {
    const kept = data.flowAccounts.filter(account =>
      !dead.has(revokedAccountTombstone('flow', 'main', account.email)));
    result.flowAccountsRemoved = data.flowAccounts.length - kept.length;
    if (result.flowAccountsRemoved) next = { ...next, flowAccounts: kept };
  }
  if (data.profiles?.length) {
    const profiles = data.profiles.map(profile => {
      if (!profile.tiktokAccountId
        || !dead.has(revokedAccountTombstone('tiktok', profile.id, profile.tiktokAccountId)))
        return profile;
      result.profilesUnlinked++;
      const copy = { ...profile };
      delete copy.tiktokAccountId;
      return copy;
    });
    if (result.profilesUnlinked) next = { ...next, profiles };
  }
  if (data.drafts.length) {
    const drafts = data.drafts.map(draft => {
      if (!draft.tiktokAccountId
        || !dead.has(revokedAccountTombstone(
          'tiktok', draft.profileId ?? 'main', draft.tiktokAccountId)))
        return draft;
      result.draftsParked++;
      const copy = { ...draft };
      delete copy.tiktokAccountId;
      delete copy.scheduledAt;
      delete copy.automatedAt;
      return copy;
    });
    if (result.draftsParked) next = { ...next, drafts };
  }
  result.data = next;
  return result;
}
export const initialWorkspace: WorkspaceData = {
  profile: {name:'Studio Demo',persona:'SELLER',category:'Kuliner',address:'',hours:''}, drafts:[],
  production: {videosPerDay: 5, recommendedTimes: ['09:00','12:00','15:00','19:00','21:00'], enabled: true},
};
