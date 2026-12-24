import { z } from 'zod';
import { accountRequest, reply } from '@/lib/account-request';
import { LegacyPurgeError, previewLegacyPurge, purgeLegacyDrafts } from '@/lib/legacy-purge';

const bodySchema = z.strictObject({
  confirm: z.literal(true),
  draftIds: z.array(z.uuid()).min(1).max(1000),
});

function admin(request: Request) {
  const { account, rejection } = accountRequest(request);
  if (rejection) return { rejection };
  if (account.role !== 'super_admin') return { rejection: reply({ code: 'forbidden' }, 403) };
  return { account };
}

function failure(error: unknown) {
  if (error instanceof LegacyPurgeError) {
    const status = error.code === 'workspace_missing' ? 404
      : error.code === 'stale_preview' ? 409 : 400;
    return reply({ code: error.code }, status);
  }
  return reply({ code: 'unavailable' }, 503);
}

// Preview purge "mulai dari nol" lane azka: dry-run, hanya membaca.
// Draft sehat/terjadwal TikTok/terbukti dilindungi, render azka yang
// sedang claimed/running ditandai blocked (lib/legacy-purge).
export async function GET(request: Request) {
  const { rejection } = admin(request);
  if (rejection) return rejection;
  try {
    return reply(previewLegacyPurge());
  } catch (error) {
    return failure(error);
  }
}

// Penghapusan wajib confirm eksplisit + draftIds persis dari preview.
// Server mengklasifikasi ulang di dalam transaksi hapus, jadi daftar
// basi/palsu tidak bisa menghapus konten sehat/terbukti/aktif.
export async function POST(request: Request) {
  const { rejection } = admin(request);
  if (rejection) return rejection;
  const parsed = bodySchema.safeParse(await request.json().catch(() => undefined));
  if (!parsed.success) return reply({ code: 'confirmation_required' }, 400);
  try {
    return reply(purgeLegacyDrafts({ confirm: true, draftIds: parsed.data.draftIds }));
  } catch (error) {
    return failure(error);
  }
}
