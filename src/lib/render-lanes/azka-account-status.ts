// Cache server-side status akun azka (API resmi GET /api/v1/status):
// popup status boleh sering dibuka tanpa memukul API azka tiap kali.
// TTL 45 detik; fetch gagal menyajikan cache lama (bukan kosong), dan
// tidak pernah ada nilai API key di hasil normalisasi klien.
import { azkaClientFromEnv, type AzkaClient, type AzkaStatus } from './azka';

export const AZKA_ACCOUNT_STATUS_TTL_MS = 45_000;

type Holder = { at: number; value?: AzkaStatus };
const holder = (globalThis as typeof globalThis & { __asikoAzkaAccountStatus?: Holder })
  .__asikoAzkaAccountStatus ??= { at: 0 };

export function resetAzkaAccountStatusCache() {
  holder.at = 0;
  holder.value = undefined;
}

export async function cachedAzkaAccountStatus(
  now = Date.now(),
  client: Pick<AzkaClient, 'status'> | undefined = azkaClientFromEnv(),
): Promise<AzkaStatus | undefined> {
  if (holder.value && now - holder.at < AZKA_ACCOUNT_STATUS_TTL_MS) return holder.value;
  if (!client) return holder.value;
  try {
    const value = await client.status();
    holder.at = now;
    holder.value = value;
    return value;
  } catch {
    // API azka gangguan sesaat: popup tetap menampilkan data terakhir
    // yang diketahui; percobaan berikutnya sesudah TTL.
    holder.at = now;
    return holder.value;
  }
}
