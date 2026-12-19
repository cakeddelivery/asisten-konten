import type { WorkspaceData } from './workspace-data';
import { isRevokedAccount } from './account-slots';
import { tiktokAccountOwnerProfileId } from './tiktok-profile-accounts';

// Business profiles. One Asiko account can run several profiles (per plan), each with its own persona, TikTok
// account, products, briefs and content, so nothing gets mixed up. They are all stored in the account's one
// workspace; the dashboard only ever sees the ACTIVE profile (a "view"), and what it saves is merged back into
// that profile. Production reads the whole workspace, so every profile's videos are still made and posted.
// Workspaces saved before profiles existed have one profile, "main", which owns every draft and product.

export const MAIN_PROFILE = 'main';
type Data = WorkspaceData;
type ProfileFields = Data['profile'];
export type BusinessProfile = ProfileFields & { id: string; tiktokAccountId?: string; tiktokUsername?: string };
export type ProfileSummary = { id: string; name: string; persona: string; tiktokAccountId?: string; tiktokUsername?: string;
  binding: 'locked' | 'mismatch' | 'unlinked'; drafts: number; products: number };

export const profileIdPattern = /^[a-z0-9][a-z0-9-]{0,39}$/;
const ownerOf = (item: { profileId?: string }) => item.profileId ?? MAIN_PROFILE;
const fieldsOf = ({ id: _id, tiktokAccountId: _t, tiktokUsername: _u, ...fields }: BusinessProfile): ProfileFields => fields; // eslint-disable-line @typescript-eslint/no-unused-vars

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
// --- Locked TikTok binding: business profile <-> TikTok account <-> production profile ---
// The canonical key is the username. An account may be an OAuth open_id in one record and
// browser:<username> in another; they are the same account only when a stored/known username proves it.
// Nothing here ever guesses a foreign account: migration needs the same username on both sides, an
// explicit businessProfileId, or drafts that already pair this profile with this exact account id.
export type TikTokIdentity = { accountId: string; username?: string };
export const cleanTikTokUsername = (value?: string) => {
  const username = value?.trim().replace(/^@/, '').toLowerCase();
  return username && /^[a-z0-9_.]{2,24}$/.test(username) ? username : undefined;
};
export const usernameOfAccount = (accountId: string | undefined, identities: TikTokIdentity[] = [], stored?: string) =>
  cleanTikTokUsername(stored) ?? (accountId?.startsWith('browser:') ? cleanTikTokUsername(accountId.slice(8))
    : cleanTikTokUsername(identities.find(item => item.accountId === accountId)?.username));
export const sameTikTokAccount = (a: string | undefined, b: string | undefined, identities: TikTokIdentity[] = [],
  storedA?: string, storedB?: string) => !!a && !!b && (a === b ||
  (!!usernameOfAccount(a, identities, storedA) && usernameOfAccount(a, identities, storedA) === usernameOfAccount(b, identities, storedB)));

/** Binding state of one profile: locked when profile + production agree, mismatch when they disagree. */
export function bindingOf(data: Data, profile: BusinessProfile, identities: TikTokIdentity[] = []): ProfileSummary['binding'] {
  const username = usernameOfAccount(profile.tiktokAccountId, identities, profile.tiktokUsername);
  if (!profile.tiktokAccountId && !username) return 'unlinked';
  const production = (data.productionProfiles ?? []).filter(item =>
    item.businessProfileId === profile.id || sameTikTokAccount(item.accountId, profile.tiktokAccountId, identities, item.tiktokUsername, profile.tiktokUsername));
  if (!production.length) return 'locked';
  return production.every(item => (!item.businessProfileId || item.businessProfileId === profile.id) &&
    (!username || !usernameOfAccount(item.accountId, identities, item.tiktokUsername) ||
      usernameOfAccount(item.accountId, identities, item.tiktokUsername) === username)) ? 'locked' : 'mismatch';
}

/**
 * Repairs/synchronises bindings in place and returns whether anything changed. Safe migration for data
 * saved before bindings existed; ambiguous or foreign accounts are left exactly as they are.
 */
export function syncTikTokBindings(data: Data, identities: TikTokIdentity[] = []): boolean {
  let changed = false;
  const profiles = profilesOf(data);
  const production = (data.productionProfiles ?? []).map(item => ({ ...item }));
  for (const profile of profiles) {
    const username = usernameOfAccount(profile.tiktokAccountId, identities, profile.tiktokUsername);
    if (username && profile.tiktokUsername !== username) { profile.tiktokUsername = username; changed = true; }
  }
  for (const item of production) {
    const username = usernameOfAccount(item.accountId, identities, item.tiktokUsername);
    // A username seen in a transient identity list is not persisted until a binding proves it.
    // Explicit binding wins when it does not contradict a known username.
    let profile = item.businessProfileId ? profiles.find(p => p.id === item.businessProfileId) : undefined;
    if (profile && username && profile.tiktokUsername && profile.tiktokUsername !== username) profile = undefined;
    // Same proven username on a business profile.
    if (!profile && username) {
      const matches = profiles.filter(p => p.tiktokUsername === username);
      if (matches.length === 1) profile = matches[0];
    }
    // Drafts already pairing one profile with this exact account id prove the owner (legacy recovery:
    // the profile link was lost but its content still names the account). Only when unambiguous and the
    // profile is not locked to a different username.
    if (!profile) {
      const owners = [...new Set(data.drafts.filter(d => d.tiktokAccountId === item.accountId).map(ownerOf))];
      const candidate = owners.length === 1 ? profiles.find(p => p.id === owners[0]) : undefined;
      if (candidate && (!candidate.tiktokUsername || !username || candidate.tiktokUsername === username)) profile = candidate;
    }
    if (!profile) continue;
    if (item.businessProfileId !== profile.id) { item.businessProfileId = profile.id; changed = true; }
    if (username && item.tiktokUsername !== username) { item.tiktokUsername = username; changed = true; }
    if (!profile.tiktokAccountId) { profile.tiktokAccountId = item.accountId; changed = true; }
    if (username && profile.tiktokUsername !== username) { profile.tiktokUsername = username; changed = true; }
  }
  if (changed) { data.profiles = profiles; if (data.productionProfiles) data.productionProfiles = production; }
  return changed;
}

export function summaries(data: Data): ProfileSummary[] {
  return profilesOf(data).map(item => ({ id: item.id, name: item.name, persona: item.persona, tiktokAccountId: item.tiktokAccountId,
    tiktokUsername: item.tiktokUsername, binding: bindingOf(data, item),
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
  const profiles = profilesOf(stored).map(item => item.id === activeId ? { ...item, ...view.profile, id: item.id, tiktokAccountId: item.tiktokAccountId, tiktokUsername: item.tiktokUsername } : item);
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
export function linkTikTok(data: Data, openId: string | undefined, username?: string, profileId?: string): Data {
  const targetId = profileId && profilesOf(data).some(item => item.id === profileId) ? profileId : activeProfileId(data);
  // A revoked TikTok account never re-links through this path. The only way back is an explicit slot
  // re-bind, which clears the tombstone. Unlinking (openId undefined) always works.
  if (openId && isRevokedAccount(data.accountSlotTombstones, 'tiktok', targetId, openId)) return data;
  const canonical = openId ? usernameOfAccount(openId, [], username) : undefined;
  // One TikTok account belongs to exactly one business profile. Linking an
  // account another profile already owns is refused outright (no-op): it
  // must never silently steal/clear that profile's binding (audit UI
  // 2026-12-19 — profile A's account was selectable inside profile B).
  if (openId) {
    const owner = tiktokAccountOwnerProfileId(profilesOf(data), { openId, username: canonical });
    if (owner && owner !== targetId) return data;
  }
  const profiles = profilesOf(data).map(item => item.id === targetId
    ? { ...item, tiktokAccountId: openId, tiktokUsername: canonical }
    : item);
  // The production profile for this account follows the chosen business profile; production settings
  // bound to other profiles are never touched by a global active-account switch.
  const productionProfiles = (data.productionProfiles ?? []).map(item => {
    const same = openId && sameTikTokAccount(item.accountId, openId, [], item.tiktokUsername, canonical);
    if (same) return { ...item, businessProfileId: targetId, tiktokUsername: canonical ?? item.tiktokUsername };
    if (!openId && item.businessProfileId === targetId) return { ...item, businessProfileId: undefined };
    return item;
  });
  return { ...data, profiles, ...(data.productionProfiles ? { productionProfiles } : {}) };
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
