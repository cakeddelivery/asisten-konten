import { z } from 'zod';
import { isShop, shopHost } from './catalog';
import { personaCTAs } from './domain';
import { plans } from './plans';
import { dialectIds } from './food';
import { accountSlotSchema, slotIssues } from './account-slots';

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
const profileFields = z.strictObject({
  name: required(80), persona, category: z.string().max(80),
  address: z.string().max(200), hours: z.string().max(100),
  // Who speaks in this account's videos. Follows the character: a woman or a man, never a separate switch.
  voice: z.enum(['female','male']).optional(),
  // Karakter (Pro and Business): the Flow character every video refers to by name. Empty uses the default cast.
  characterName: z.string().trim().max(60).optional(),
  // How the creator speaks in a culinary review (Review kuliner): e.g. medhok Jawa Timuran. Absent is relaxed Indonesian.
  dialect: z.enum(dialectIds).optional(),
});
// A culinary profile may be a food creator reviewing many outlets: each product then carries its own outlet and place.
const outletComplete = (item: { persona: string; category: string; address: string; hours: string }) => item.persona !== 'UMKM_OFFLINE' ||
  !!(item.category.trim() && (/kuliner/i.test(item.category) || (item.address.trim() && item.hours.trim())));
const profile = profileFields.refine(outletComplete);
// A business profile: its own persona and TikTok account; briefs and products carry its id (see lib/profiles).
const businessProfile = profileFields.extend({ id: profileId, tiktokAccountId: z.string().min(1).max(200).optional() }).refine(outletComplete);
const product = z.strictObject({
  id: z.uuid(), persona, category: z.string().max(80), name: required(100),
  knowledge: required(1500), target: z.string().max(500), shopId: z.string().max(40),
  weight: z.number().int().min(0).max(100), profileId: profileId.optional(),
  // Review kuliner (UMKM offline, Kuliner): the outlet's real price, name and place, said and shown in the video.
  food: z.strictObject({
    price: z.number().int().min(1).max(999_999_999), outlet: required(60), location: required(60),
    highlight: z.string().trim().max(80).optional(), order: z.string().trim().max(100).optional(),
  }).optional(),
}).refine(item => safeTarget(item.target,item.persona) &&
  (!isShop(item.persona) || /^\d*$/.test(item.shopId)));
const brief = z.strictObject({
  title: required(100), persona, goal: required(200), audience: required(200), tone: required(100),
  duration: z.enum(['8','10','15','20','25','30']),
  // Video resolution in Flow. Optional so briefs saved before it existed still load; they are 720p.
  resolution: z.enum(['360p','720p']).optional(), restrictions: required(300), cadence: required(150), cta: required(80),
}).refine(item => personaCTAs[item.persona].includes(item.cta));
const draft = z.strictObject({
  id: z.uuid(), brief, caption: required(1820), scheduledAt: z.iso.datetime().optional(),
  // The TikTok account this video is produced for. Optional so drafts saved before multi-account support still load.
  tiktokAccountId: z.string().min(1).max(200).optional(),
  // The business profile this video belongs to. Absent on drafts saved before profiles: they belong to "main".
  profileId: profileId.optional(),
  // Creative direction written by the AI copywriter for this video: Indonesian spoken lines and product facts.
  direction: z.strictObject({
    lines: z.array(z.string().trim().min(1).max(160)).max(8),
    product_notes: z.string().trim().max(300),
  }).optional(),
  product: product.optional(), automatedAt: z.number().int().nonnegative().max(8.64e15).optional(), trend: z.boolean().optional(),
  // True once duration/resolution were changed for this video alone; otherwise they follow the profile's production settings.
  qualityOverride: z.boolean().optional(),
}).refine(item => (!item.product || item.product.persona === item.brief.persona) &&
  (item.automatedAt === undefined || !!item.scheduledAt));
export const productionProfile = z.strictObject({
  accountId: z.string().min(1).max(200),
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
});

export const workspaceSchema = z.strictObject({
  // The plan's own quota is checked when a workspace is saved; this is only the largest any plan allows.
  profile, drafts: z.array(draft).max(Math.max(...plans.map(plan => plan.videos))),
  // Subscription is a workspace-level setting (not a TikTok account setting). Existing workspaces default to Free.
  plan: z.enum(['FREE','BASIC','PRO','BUSINESS']).default('FREE'),
  production: z.strictObject({
    videosPerDay: z.number().int().min(1).max(50),
    recommendedTimes: z.array(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)).min(1).max(12),
    enabled: z.boolean(),
  }).optional(),
  productionProfiles: z.array(productionProfile).max(20).optional(),
  flowAccounts: z.array(z.strictObject({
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
  const slots = workspace.drafts.flatMap(item => item.scheduledAt ? [Date.parse(item.scheduledAt)] : []);
  if (new Set(emails).size !== emails.length) ctx.addIssue({code:'custom', path:['flowAccounts'], message:'Akun Flow duplikat.'});
  if (new Set(slots).size !== slots.length || ids.some(items => new Set(items.map(item => item.id)).size !== items.length)) {
    ctx.addIssue({code:'custom', message:'ID atau slot jadwal duplikat.'});
  }
  for (const message of slotIssues(workspace.accountSlots ?? [])) {
    ctx.addIssue({code:'custom', path:['accountSlots'], message});
  }
});

export type WorkspaceData = z.input<typeof workspaceSchema>;
export const initialWorkspace: WorkspaceData = {
  profile: {name:'Studio Demo',persona:'SELLER',category:'Kuliner',address:'',hours:''}, drafts:[],
  production: {videosPerDay: 5, recommendedTimes: ['09:00','12:00','15:00','19:00','21:00'], enabled: true},
};
