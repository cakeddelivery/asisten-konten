import type { WorkspaceData } from './workspace-data';
import { isRevokedAccount } from './account-slots';

// Business profiles. One Asiko account can run several profiles (per plan), each with its own persona, TikTok
// account, products, briefs and content, so nothing gets mixed up. They are all stored in the account's one
// workspace; the dashboard only ever sees the ACTIVE profile (a "view"), and what it saves is merged back into
// that profile. Production reads the whole workspace, so every profile's videos are still made and posted.
// Workspaces saved before profiles existed have one profile, "main", which owns every draft and product.

export const MAIN_PROFILE = 'main';
type Data = WorkspaceData;
type ProfileFields = Data['profile'];
export type BusinessProfile = ProfileFields & { id: string; tiktokAccountId?: string };
export type ProfileSummary = { id: string; name: string; persona: string; tiktokAccountId?: string; drafts: number; products: number };

export const profileIdPattern = /^[a-z0-9][a-z0-9-]{0,39}$/;
const ownerOf = (item: { profileId?: string }) => item.profileId ?? MAIN_PROFILE;
const fieldsOf = ({ id: _id, tiktokAccountId: _t, ...fields }: BusinessProfile): ProfileFields => fields; // eslint-disable-line @typescript-eslint/no-unused-vars

export function profilesOf(data: Data): BusinessProfile[] {
  return data.profiles?.length ? data.profiles.map(item => ({ ...item })) : [{ id: MAIN_PROFILE, ...data.profile }];
}
export function activeProfileId(data: Data) {
  const list = profilesOf(data);
  return list.some(item => item.id === data.activeProfileId) ? data.activeProfileId! : list[0].id;
}
export function activeProfile(data: Data) {
  const id = activeProfileId(data);
  return profilesOf(data).find(item => item.id === id)!;
}
export function summaries(data: Data): ProfileSummary[] {
  return profilesOf(data).map(item => ({ id: item.id, name: item.name, persona: item.persona, tiktokAccountId: item.tiktokAccountId,
    drafts: data.drafts.filter(d => ownerOf(d) === item.id).length, products: (data.products ?? []).filter(p => ownerOf(p) === item.id).length }));
}

// What the dashboard sees: the active profile's own drafts and products, and its profile fields as `profile`.
export function viewOf(data: Data): Data {
  const active = activeProfile(data);
  return {
    ...data, profile: fieldsOf(active),
    drafts: data.drafts.filter(item => ownerOf(item) === active.id),
    products: (data.products ?? []).filter(item => ownerOf(item) === active.id),
    profiles: profilesOf(data), activeProfileId: active.id,
  };
}

// Puts a saved view back: the active profile's drafts and products are replaced, every other profile's are kept,
// and settings shared by all profiles (production, Flow pool, plan) come from the view.
export function mergeView(saved: Data | undefined, view: Data): Data {
  // The first save of a new workspace merges into the view itself, so its profile changes are kept too.
  const stored = saved ?? { ...view, drafts: [], products: [] };
  const activeId = activeProfileId(stored);
  const profiles = profilesOf(stored).map(item => item.id === activeId ? { ...item, ...view.profile, id: item.id, tiktokAccountId: item.tiktokAccountId } : item);
  const mine = <T extends { profileId?: string }>(items: T[]) => items.map(item => ({ ...item, profileId: activeId }));
  return {
    ...view,
    profile: fieldsOf(profiles.find(item => item.id === activeId)!),
    drafts: [...stored.drafts.filter(item => ownerOf(item) !== activeId), ...mine(view.drafts)],
    products: [...(stored.products ?? []).filter(item => ownerOf(item) !== activeId), ...mine(view.products ?? [])],
    profiles, activeProfileId: activeId,
  };
}

export function switchProfile(data: Data, id: string): Data | undefined {
  const list = profilesOf(data);
  const target = list.find(item => item.id === id);
  if (!target) return;
  return { ...data, profiles: list, activeProfileId: id, profile: fieldsOf(target) };
}
export function addProfile(data: Data, input: { id: string; name: string; persona: ProfileFields['persona']; category?: string }): Data {
  const profile: BusinessProfile = { id: input.id, name: input.name, persona: input.persona, category: input.category ?? '', address: '', hours: '' };
  return switchProfile({ ...data, profiles: [...profilesOf(data), profile] }, input.id)!;
}
// A profile can be removed once its briefs and products are gone; the last profile always stays.
export function removeProfile(data: Data, id: string): Data | 'last' | 'not_empty' | undefined {
  const list = profilesOf(data);
  if (!list.some(item => item.id === id)) return;
  if (list.length === 1) return 'last';
  if (data.drafts.some(item => ownerOf(item) === id) || (data.products ?? []).some(item => ownerOf(item) === id)) return 'not_empty';
  const rest = list.filter(item => item.id !== id);
  const activeId = activeProfileId(data) === id ? rest[0].id : activeProfileId(data);
  return switchProfile({ ...data, profiles: rest }, activeId);
}
export function linkTikTok(data: Data, openId: string | undefined): Data {
  const activeId = activeProfileId(data);
  // A revoked TikTok account never re-links through this path — including
  // the dashboard's auto-link of the global active account into an empty
  // profile. The only way back is an explicit slot re-bind, which clears
  // the tombstone. Unlinking (openId undefined) always works.
  if (openId && isRevokedAccount(data.accountSlotTombstones, 'tiktok', activeId, openId)) {
    return data;
  }
  return { ...data, profiles: profilesOf(data).map(item => item.id === activeId ? { ...item, tiktokAccountId: openId } : item) };
}

/** Whether linking this account to the active profile would resurrect a revoked account. */
export function tiktokLinkRevoked(data: Data, openId: string | undefined): boolean {
  return !!openId &&
    isRevokedAccount(data.accountSlotTombstones, 'tiktok', activeProfileId(data), openId);
}
// The profile a draft belongs to (its voice and character are used when the video is rendered).
export function profileForDraft(data: Data, draft: { profileId?: string }) {
  const list = profilesOf(data);
  return list.find(item => item.id === ownerOf(draft)) ?? list[0];
}
