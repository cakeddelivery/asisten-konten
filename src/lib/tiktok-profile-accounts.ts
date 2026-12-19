// Per-profile TikTok account visibility (audit UI 2026-12-19).
//
// Each business profile is locked to its own TikTok account (Diana ->
// @diana.livina, ASIKO -> @lamonganasli). The "Akun aktif" dropdown and the
// Akun Terhubung page used to list every detected account in every profile,
// so profile A's account was visible — and selectable — inside profile B.
// These pure helpers decide what one profile may see/choose: its own bound
// account, or (only while the profile is still unlinked) accounts that no
// other profile owns, so a first explicit link stays possible. An account
// owned by another profile is never shown and never selectable here; the
// same account under an OAuth open_id and browser:<username> is one account
// when the username proves it.

export type ProfileTikTokBinding = {
  id: string;
  tiktokAccountId?: string;
  tiktokUsername?: string;
};
export type DetectedTikTokAccount = { openId: string; username?: string };

const clean = (value?: string) => {
  const username = value?.trim().replace(/^@/, '').toLowerCase();
  return username && /^[a-z0-9_.]{2,24}$/.test(username) ? username : undefined;
};
const usernameOf = (accountId?: string, username?: string) =>
  clean(username) ?? (accountId?.startsWith('browser:') ? clean(accountId.slice(8)) : undefined);

/** Whether a detected account is the account a profile is bound to. */
export function accountBelongsToProfile(
  account: DetectedTikTokAccount,
  profile: ProfileTikTokBinding,
): boolean {
  if (profile.tiktokAccountId && profile.tiktokAccountId === account.openId) return true;
  const bound = usernameOf(profile.tiktokAccountId, profile.tiktokUsername);
  const detected = usernameOf(account.openId, account.username);
  return !!bound && !!detected && bound === detected;
}

/** The profile that owns this account, if any profile is bound to it. */
export function tiktokAccountOwnerProfileId(
  profiles: readonly ProfileTikTokBinding[],
  account: DetectedTikTokAccount,
): string | undefined {
  return profiles.find(profile => accountBelongsToProfile(account, profile))?.id;
}

/**
 * Accounts the active profile may see and choose. A bound profile sees only
 * its own account; an unlinked profile sees only accounts no other profile
 * owns (for its first explicit link).
 */
export function tiktokAccountsForProfile<T extends DetectedTikTokAccount>(
  accounts: readonly T[],
  profiles: readonly ProfileTikTokBinding[],
  activeProfileId?: string,
): T[] {
  const active = profiles.find(profile => profile.id === activeProfileId) ?? profiles[0];
  if (!active) return [];
  const bound = !!(active.tiktokAccountId || usernameOf(active.tiktokAccountId, active.tiktokUsername));
  return accounts.filter(account => {
    const owner = tiktokAccountOwnerProfileId(profiles, account);
    if (bound) return owner === active.id;
    return owner === undefined || owner === active.id;
  });
}
