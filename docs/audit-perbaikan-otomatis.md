# Aturan berdiri: audit ASIKO langsung perbaiki

Perintah Cak, 20 Desember 2026 pukul 17.13 WIB:

> "jangan cuma melaporkan apa yang terjadi tapi sekaligus lakukan
> perbaikan tanpa aku suruh dong"

Artinya, setiap audit/cek ASIKO berikutnya:

1. Temuan langsung perbaiki pada pekerjaan yang sama — buat perbaikan
   lengkap (kode + tes regresi + typecheck/build) dan PR draft, tanpa
   menunggu disuruh lagi dan tanpa berhenti di laporan saja.
2. Laporan tetap jujur: akar masalah, yang diperbaiki, hasil tes, dan
   yang belum terbukti live disebut apa adanya.
3. Batas yang tidak berubah:
   - merge/deploy tetap perintah eksplisit Cak untuk PR itu;
   - produk yang beda dari foto referensi tidak pernah disetujui sistem;
   - anti-dobel, label AI, pengecekan konten, dan keranjang kuning
     tidak dilonggarkan;
   - tidak menyimpan cookie/sesi, tidak ada rotasi akun diam-diam,
     login tetap manual oleh pemilik.

## Konten terlewat di-skip (perintah Cak 2026-12-20 19.30 WIB)

Konten yang jam tayangnya terlewat lebih dari grace 60 menit di-skip
terminal (`skipped_overdue`): sistem tidak retry storyboard/render/
posting/revive/sweep untuknya dan tidak menggesernya ke slot berikutnya.
Hanya retry/reschedule manual owner yang menghidupkan lagi. Produksi
fokus konten baru slot berikutnya dengan brief terkunci terbaru.
Yang mungkin sudah tayang/terjadwal native tidak di-skip jadi repost:
proof/verify read-only sampai deadline 24 jam, lalu terminal
`proof_unverified`/`verify_unverified`; retry manual masuk verify dulu.
Anti-dobel, label AI, pengecekan konten, keranjang kuning tetap wajib.
