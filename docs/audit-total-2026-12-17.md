# Audit total ASIKO — 17 Desember 2026

Basis: main `0ad60e8`. Cakupan: frontend/UI-UX portal member, backend, keamanan data, logika bisnis.
PR audit ini hanya berisi perbaikan aman yang teruji; tidak merge/deploy otomatis.

## Diperbaiki di PR ini

### Frontend / UX pemula
- Warning per profil terbuka secara default; ringkasan profil tetap terlihat di mobile; label grup profil diberi gaya.
- Laporan agent perawatan (non-urgent) dilipat dan dipindah di bawah warning.
- Default tema terang untuk member baru; pilihan manual gelap tetap dihormati.
- Chip status connector dan tombol profil punya nama aksesibel dinamis.
- Teks deskripsi non-urgent dilipat dengan `HelpDetails` (Akun Terhubung, Produksi profil/Autopilot/subtitle/sapaan/storyboard/keranjang kuning), ringkasan tetap terlihat.
- Peringatan slot melebihi batas paket dan pilihan menghubungkan akun naik keluar dari Detail slot.
- Field ID TikTok Shop keluar dari Pengaturan lanjutan.
- Binding profil tidak sinkron tampil sebagai pill warn + tombol Pilih akun; hapus profil berisi konten dinonaktifkan.
- Tombol Setujui storyboard menjadi primary; warna storyboard memakai token tema.
- Target sentuh diperbesar, input mobile 16px anti-zoom iOS, kontras teks faint diperbaiki, skip-link, semantik tab diperbaiki.
- Animasi ringan: expand/collapse, transisi panel/kartu/tombol, hover lift hanya perangkat hover, semua menghormati `prefers-reduced-motion`.
- Bug kalender: item ke-6+ tidak lagi hilang diam-diam; agenda menampilkan sisa jumlah.
- Menu Buat briefing masuk sidebar desktop; warning tampil di semua section.

### Backend / keamanan data
- Endpoint penyimpanan cookie/sesi browser dinonaktifkan (410). Login tetap di Chrome connector PC/VPS; Asiko tidak menerima/menyimpan cookie Google/TikTok atau session ID.
- Super admin dapat menghapus tuntas baris sesi legacy (`DELETE` + konfirmasi); payload tidak pernah dibaca kembali.
- API lokal connector menolak Host non-loopback (anti DNS-rebinding) dan Origin/Sec-Fetch-Site lintas situs.
- Header HSTS ditambahkan; header keamanan lain yang sudah ada dipertahankan.
- `.env.example` terverifikasi kosong pada key secret dan dijaga tes regresi.
- Connector rilis naik ke `2026121705` agar bundle baru terdistribusi sebagai rilis baru.

## Sisa risiko / tindak lanjut operasional
- Secret yang pernah masuk riwayat Git sebelum file contoh dibersihkan tetap harus dirotasi dan riwayat dibersihkan oleh owner; PR ini tidak dapat mencabut secret lama.
- Baris sesi legacy di database produksi, bila ada, perlu dihapus tuntas oleh super admin sesudah deploy; jangan dibaca/dipakai ulang.
- Connector PC Windows perlu update manual ke rilis baru; VPS dapat auto-update sesudah deploy.
- Token connector tetap setara kredensial mesin: jaga seperti kata sandi, cabut installer lama yang tidak dipakai.
- Audit visual live viewport kecil dan uji keyboard/screen-reader tetap disarankan sesudah deploy.

### Logika bisnis (audit anak: bisnis + backend/security)
- Prioritas mesin PC-dulu kini benar-benar terpasang: claim render legacy, posting, storyboard, dan character menunggu (`higher_priority_machine_available`) bila mesin prioritas lebih tinggi melaporkan segar dan siap; claim slot tetap mengikuti affinity akun aktif. Siap render kini mensyaratkan saldo dikenal positif dan, bila waktu baca dilaporkan, segar ≤5 menit; siap posting mensyaratkan `loggedIn === true`.
- Anti-dobel: pembuatan job manual memakai `ensureConnectorJob` (idempoten per draft), dan `ensure*` berjalan dalam `BEGIN IMMEDIATE` sehingga scheduler + retry manual tidak menyisipkan dua job live.
- Binding fail-closed: akun asing ber-username tidak lagi ditebak masuk profil tunggal; binding eksplisit yang username-nya mismatch menjadi blocker, bukan memilih profil lain; menghubungkan akun TikTok membersihkan link lama akun yang sama di profil lain.
- Storyboard: heartbeat/finish/fail mensyaratkan lease belum kedaluwarsa; kegagalan overlay hook thumbnail tidak lagi menyimpan thumbnail tanpa teks hook.

## Sisa risiko yang belum diperbaiki (perlu PR/keputusan terpisah)
- Token connector masih global tanpa ikatan mesin/scope/revoke per mesin; satu token bocor = kendali produksi luas (termasuk menyamar mesin layar). Perlu token per mesin + scope + UI revoke bertahap.
- API lokal connector belum ber-token lokal; Host/Origin-check sudah ditambah, token lokal + cap body + batas profileDir menyusul.
- Cap body/rate-limit route mahal dan kuota storage total per space belum seragam.
- Storyboard belum fingerprint input (perubahan produk/foto sesudah approve), fallback komposit server masih dipakai semua scene (bukan hanya thumbnail), QC hook/safe-zone belum terukur.
- Saldo Flow segar belum satu definisi di semua jalur claim/affinity/health; `creditsReadAt`/`scanState` belum dikirim claim connector.
- Cover/thumbnail: hook dapat sama antar-draft, safe-zone prompt vs renderer belum satu kotak terukur, kegagalan cover belum menjadi hold.
- CTA rotator belum disimpan sebagai `ctaVariantId` per draft; reschedule/`commentAsk:false`/fakta produk dapat membuat caption dan CTA lisan tidak selaras.
- Warning key belum sepenuhnya per profil+akun+mesin; warning kredit/offline masih sebagian global.
- Kuota paket (draft tersimpan vs video/bulan) dan limit Flow pool global vs per profil perlu keputusan produk.


## Adopsi insight video cerita untuk affiliate (tambahan Cak)
- Diadopsi yang cocok saja: hook detik 0 pertanyaan/fakta mengejutkan/manfaat, satu video satu produk/satu pesan, visual berganti 3-5 detik dengan menambah shot pendek (bukan stretch/zoom foto diam), frame pertama tidak hitam, akhir tidak freeze, CTA akhir maks ±2 detik + rotator komentar/keranjang kuning, storyboard per scene sebelum kredit Flow, karakter/produk konsisten dari referensi asli, anti-glitch fisika benda/tangan/wajah, variasi close-up/medium/wide/detail/proses-reaksi/cutaway, kalimat utuh tidak terpotong transisi, tidak ada jeda sunyi >1 detik bila ada dialog/VO, thumbnail hook safe-zone tidak menutup subjek, caption kata kunci + label AI saat posting, QC still frame-by-frame (4 still/klip), anti-dobel render/posting.
- Tidak diadopsi: durasi cerita 30-50 detik, struktur cerita, aturan lip-sync dan subtitle spesifik video cerita.
- Brief connector naik ke `affiliate-video-rules-v4`, rilis `2026121705`.

## Adopsi prioritas KOCu (tambahan Cak)
- Wizard pemula 3 langkah di Beranda (Profil & jenis konten → Product Knowledge → Jadwal/Autopilot) dengan status beres/belum per langkah.
- Simulator kredit & ritme sebelum generate: kredit/video, hari, minggu, bulan, posting/minggu, dan kecukupan saldo yang diisi user. Estimasi tarif Flow, tanpa klaim views/cuan.
- Product Knowledge terstruktur per produk (harga, manfaat, target, keunggulan, varian, stok, area layanan, jam operasional) digabung ke knowledge yang dibaca penulis naskah.
- Character Studio per profil: Tanpa Wajah / Tangan Saja / Model In Frame + Character Lock, masuk brief render sebagai arahan visual.
- Storyboard foto scene sebagai frame pertama Flow: still hook yang lulus QC/disetujui owner dikirim sebagai referensi pertama (image-to-video), sesudahnya karakter/produk/background; fallback melepas referensi bila pilot menolak sebelum kredit terpakai.
- Rotasi produk berbobot: pratinjau porsi dan urutan produk berikutnya di Beranda (mesin rotasi Autopilot yang sama, bobot 0 = jeda).
- Tren/hook dan thumbnail A/B: variasi hook deterministik + dua varian thumbnail; pemenang ditentukan performa nyata, tanpa metrik palsu.
- Tidak diadopsi: penyimpanan sesi/cookie, rotator akun diam-diam, klaim views/cuan, platform "segera" seolah tersedia.
- Brief connector naik ke `kocu-adoption-v5`, rilis `2026121706`.
