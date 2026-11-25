import { z } from 'zod';
import { isShop, jakartaWeek } from './catalog';
import { personaCTAs } from './domain';
import { plans } from './plans';

export function safeTarget(target: string, persona: string) {
  if (!target) return true;
  try {
    const url = new URL(target);
    return url.protocol === 'https:' && !url.username && !url.password &&
      (!isShop(persona) || /(^|\.)(tiktok\.com|tiktokglobalshop\.com|tiktokshop\.com)$/i.test(url.hostname));
  } catch {
    return false;
  }
}

const required = (max: number) => z.string().trim().min(1).max(max);
const persona = z.enum(['SELLER','AFFILIATOR','SERVICE','UMKM_OFFLINE']);
const profile = z.strictObject({
  name: required(80), persona, category: z.string().max(80),
  address: z.string().max(200), hours: z.string().max(100),
}).refine(item => item.persona !== 'UMKM_OFFLINE' || !!(item.category.trim() && item.address.trim() && item.hours.trim()));
const product = z.strictObject({
  id: z.uuid(), persona, category: z.string().max(80), name: required(100),
  knowledge: required(1500), target: z.string().max(500), shopId: z.string().max(40),
  weight: z.number().int().min(0).max(100),
}).refine(item => safeTarget(item.target,item.persona) &&
  (!isShop(item.persona) || ((!!item.target || !!item.shopId) && /^\d*$/.test(item.shopId))));
const brief = z.strictObject({
  title: required(100), persona, goal: required(200), audience: required(200), tone: required(100),
  duration: z.enum(['15','30','60']), restrictions: required(300), cadence: required(150), cta: required(80),
}).refine(item => personaCTAs[item.persona].includes(item.cta));
const draft = z.strictObject({
  id: z.uuid(), brief, caption: required(1820), scheduledAt: z.iso.datetime().optional(),
  product: product.optional(), automatedAt: z.number().int().nonnegative().max(8.64e15).optional(), trend: z.boolean().optional(),
}).refine(item => (!item.product || item.product.persona === item.brief.persona) &&
  (item.automatedAt === undefined || !!item.scheduledAt));

export const workspaceSchema = z.strictObject({
  profile, drafts: z.array(draft).max(plans[0].videos),
  flowAccounts: z.array(z.strictObject({
    email: z.email().max(254).toLowerCase(),
    credits: z.number().int().min(0).max(1_000_000),
    updatedAt: z.iso.datetime(),
  })).max(100).optional(),
  affiliate: z.string().regex(/^ASKO[A-F0-9]{8}$/).optional(), products: z.array(product).max(100).optional(),
}).superRefine((workspace, ctx) => {
  const weeks = workspace.drafts.flatMap(item => item.scheduledAt ? [jakartaWeek(Date.parse(item.scheduledAt))] : []);
  const ids = [workspace.drafts, workspace.products ?? []];
  const emails = (workspace.flowAccounts ?? []).map(account => account.email);
  if (new Set(emails).size !== emails.length) ctx.addIssue({code:'custom', path:['flowAccounts'], message:'Akun Flow duplikat.'});
  if (new Set(weeks).size !== weeks.length || ids.some(items => new Set(items.map(item => item.id)).size !== items.length)) {
    ctx.addIssue({code:'custom', message:'ID atau slot jadwal duplikat.'});
  }
});

export type WorkspaceData = z.input<typeof workspaceSchema>;
export const initialWorkspace: WorkspaceData = {
  profile: {name:'Studio Demo',persona:'SELLER',category:'Kuliner',address:'',hours:''}, drafts:[],
};
