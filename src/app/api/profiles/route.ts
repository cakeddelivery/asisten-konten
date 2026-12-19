import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { accountRequest, reply } from '@/lib/account-request';
import { effectivePlan, planFor } from '@/lib/accounts';
import { addProfile, activeProfileId, linkTikTok, profilesOf, removeProfile, summaries, switchProfile, syncTikTokBindings, tiktokLinkRevoked } from '@/lib/profiles';
import { isRevokedAccount } from '@/lib/account-slots';
import { listTikTokAccountIdentities, setActiveTikTokAccount, tiktokAccountIds } from '@/lib/tiktok';
import { tiktokAccountOwnerProfileId } from '@/lib/tiktok-profile-accounts';
import { database, readPayload, readRow, startingWorkspace, updateWorkspace } from '@/lib/workspace-store';
import { serverBlockers } from '@/lib/production-health-server';

const persona = z.enum(['SELLER', 'AFFILIATOR', 'SERVICE', 'UMKM_OFFLINE']);
const limitOf = (account: Parameters<typeof effectivePlan>[0]) => planFor(effectivePlan(account)).profiles;

// Business profiles of the signed-in account (see lib/profiles): GET lists them; POST adds one (up to the plan's
// number) and makes it active; PATCH {id} switches, {link} ties a TikTok account to the active profile;
// DELETE ?id= removes an empty profile.
export async function GET(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  const db = database();
  try {
    const row = readRow(db, account);
    const data = row ? readPayload(row.payload) : startingWorkspace(account);
    syncTikTokBindings(data, listTikTokAccountIdentities());
    // Warning badge per profile in the picker, so a blocked profile is
    // visible before switching into it (audit 2026-12-18).
    const warnings: Record<string, number> = {};
    if (account.role === 'super_admin') {
      try {
        for (const blocker of serverBlockers()) {
          if (blocker.report) continue;
          const key = blocker.profileId ?? 'shared';
          warnings[key] = (warnings[key] ?? 0) + 1;
        }
      } catch { /* picker still works without badges */ }
    }
    return reply({ profiles: summaries(data), active: activeProfileId(data), limit: limitOf(account), warnings });
  } finally { db.close(); }
}

function result(outcome: ReturnType<typeof updateWorkspace>, account: Parameters<typeof limitOf>[0]) {
  if (outcome === 'conflict') return reply({ code: 'conflict', message: 'Ruang kerja baru saja berubah. Coba lagi.' }, 409);
  if (typeof outcome === 'string') return reply({ code: outcome, message: messages[outcome] ?? 'Perubahan belum bisa disimpan.' }, 422);
  return reply({ profiles: summaries(outcome.data), active: activeProfileId(outcome.data), limit: limitOf(account) });
}
const messages: Record<string, string> = {
  limit: 'Jumlah profil sudah sesuai batas paket Anda. Upgrade paket untuk menambah profil.',
  last: 'Profil terakhir tidak bisa dihapus.',
  not_empty: 'Hapus dulu brief dan produk di profil ini, lalu hapus profilnya.',
  not_found: 'Profil tidak ditemukan.',
  invalid: 'Isi nama profil dan pilih persona.',
  tiktok_revoked: 'Akun TikTok ini sudah dicabut dari Asiko dan tidak ditautkan lagi. Hubungkan kembali lewat slot Akun Terhubung bila memang diinginkan.',
  tiktok_other_profile: 'Akun TikTok ini milik profil bisnis lain dan tidak bisa dipilih di profil ini. Ganti profil dulu bila memang akun itu yang ingin dipakai.',
};

export async function POST(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  const parsed = z.object({ name: z.string().trim().min(1).max(80), persona, category: z.string().trim().max(80).optional() }).safeParse(await request.json().catch(() => undefined));
  if (!parsed.success) return reply({ code: 'invalid', message: messages.invalid }, 400);
  const limit = limitOf(account);
  return result(updateWorkspace(account, data => profilesOf(data).length >= limit ? 'limit'
    : addProfile(data, { id: randomUUID().slice(0, 8), name: parsed.data.name, persona: parsed.data.persona, category: parsed.data.category })), account);
}

export async function PATCH(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  const body = await request.json().catch(() => undefined) as { id?: unknown; link?: unknown; username?: unknown; profileId?: unknown } | undefined;
  if (typeof body?.id === 'string') {
    const id = body.id;
    const outcome = updateWorkspace(account, data => switchProfile(data, id) ?? 'not_found');
    // On the production side the active TikTok account follows the profile, so new briefs go to the right account.
    if (typeof outcome !== 'string' && account.role === 'super_admin') {
      const openId = profilesOf(outcome.data).find(item => item.id === id)?.tiktokAccountId;
      // A revoked account never becomes the global active account again by
      // switching profiles.
      if (openId && tiktokAccountIds().includes(openId) &&
        !isRevokedAccount(outcome.data.accountSlotTombstones, 'tiktok', id, openId)) {
        setActiveTikTokAccount(openId);
      }
    }
    return result(outcome, account);
  }
  if (body?.link === null || typeof body?.link === 'string') {
    const openId = typeof body.link === 'string' ? body.link.slice(0, 200) : undefined;
    // Explicit binding: the chosen account locks to the named (or open) business profile with its
    // canonical username; a global active-account switch never rewrites another profile.
    const username = typeof body.username === 'string' ? body.username.slice(0, 40)
      : listTikTokAccountIdentities().find(item => item.accountId === openId)?.username;
    const profileId = typeof body.profileId === 'string' ? body.profileId.slice(0, 40) : undefined;
    const outcome = updateWorkspace(account, data => {
      if (tiktokLinkRevoked(data, openId)) return 'tiktok_revoked';
      // An account owned by another business profile is never selectable
      // here (audit UI 2026-12-19): refuse instead of stealing its binding.
      if (openId) {
        const targetId = profileId && profilesOf(data).some(item => item.id === profileId)
          ? profileId : activeProfileId(data);
        const owner = tiktokAccountOwnerProfileId(profilesOf(data), { openId, username });
        if (owner && owner !== targetId) return 'tiktok_other_profile';
      }
      return linkTikTok(data, openId, username, profileId);
    });
    // A deliberate link of the open profile also aims the global active
    // account at it (production), unless the account was revoked above.
    if (typeof outcome !== 'string' && openId && account.role === 'super_admin' &&
      tiktokAccountIds().includes(openId)) {
      setActiveTikTokAccount(openId);
    }
    return result(outcome, account);
  }
  return reply({ code: 'invalid' }, 400);
}

export async function DELETE(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return rejection;
  const id = new URL(request.url).searchParams.get('id') ?? '';
  return result(updateWorkspace(account, data => removeProfile(data, id) ?? 'not_found'), account);
}
