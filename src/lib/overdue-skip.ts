// SKIP OVERDUE (perintah Cak 2026-12-20 19.30 WIB): konten yang jam
// tayangnya terlewat di-skip, tidak di-retry terus oleh sistem. Hanya
// Cak yang menekan retry manual yang menghidupkannya lagi; produksi
// fokus ke konten baru slot berikutnya dengan brief terkunci terbaru.
//
// Grace 60 menit sesudah jam tayang: posting tepat waktu, lease posting
// (maks 45 menit) dan retry pre-Post singkat masih boleh selesai di
// dalam jendela ini. Lewat grace, percobaan otomatis BARU tidak dimulai
// lagi (storyboard/render/posting/revive/sweep); yang sedang in-flight
// tidak ditarik paksa, selesai/gagal dulu lalu sweep memutuskan.
export const OVERDUE_GRACE_MS = 60 * 60_000;
// Bukti link untuk yang mungkin sudah tayang/terjadwal native tetap
// dikejar (read-only, anti-dobel), tapi tidak selamanya: lewat 24 jam
// dari jam tayang ia terminal proof_unverified/verify_unverified,
// bukan "posted" dan bukan repost. Retry manual owner masuk jalur
// verify dulu, tidak pernah posting buta.
export const PROOF_DEADLINE_MS = 24 * 3600_000;
export const isOverdue = (due: number | null | undefined, now = Date.now()) =>
  typeof due === 'number' && Number.isFinite(due) && due < now - OVERDUE_GRACE_MS;
export const proofExpired = (due: number | null | undefined, now = Date.now()) =>
  typeof due === 'number' && Number.isFinite(due) && due < now - PROOF_DEADLINE_MS;
export const SKIPPED_OVERDUE_CODE = 'skipped_overdue';
