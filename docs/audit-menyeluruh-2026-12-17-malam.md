# Audit menyeluruh ASIKO — 17 Des 2026 malam (main cb5d671)

Tujuan aplikasi: produksi otomatis sampai posting TikTok (profil/binding,
briefing, Product Knowledge, Character Studio, storyboard/QC/thumbnail,
render Flow PC prioritas/VPS fallback, auto-scan saldo, antrean/claim,
Autopilot, keranjang kuning/CTA rotator, warning per profil, panel cek
produksi, layar connector, slot multi-akun flag off, wizard/simulator/
rotasi/tren/thumbnail A/B). Audit statis + suite tes; bukti live tetap
scan/render/posting di mesin owner sesudah deploy.

## Diperbaiki di PR ini
1. Slot Autopilot global lintas akun: `taken` hanya menit, akun kedua
   (ASIKO 09.00 vs Diana 09.00) kelaparan permanen. Kini per akun TikTok
   di `planAutopilot` dan `addAutopilotDrafts` (+dedupe dalam batch).
2. Cek Origin hilang di POST storyboard (membelanjakan kredit Flow) dan
   DELETE purge browser-session. Helper `sameOriginWrite` bersama.
3. Bundle connector denylist: file apa pun di folder connector ikut
   terkirim. Kini allowlist `.mjs/.mts/.js/.md/.ps1` + `VERSION` +
   `package.json`; `worker.json`/`profiles.json` tidak pernah ikut.
4. Kode simpan/baca/dekripsi cookie browser-session legacy masih hidup
   walau API 410. Dihapus; tersisa list metadata + purge super-admin.
5. `.env.example` tidak lengkap: nama variabel penting ditambah dengan
   nilai kosong, `ASIKO_ACCOUNT_SLOTS=off` eksplisit.

## Sisa risiko (belum di PR ini, urut prioritas)
1. Token connector global tanpa binding mesin/scope/revoke: pemegang satu
   token bisa mengambil relay Gemini (API key mentah), input Layar mesin
   lain, dan claim job. Perlu token per mesin + scope + revoke + rotasi
   token lama sebelum user eksternal bertambah.
2. API lokal connector tanpa autentikasi: proses lokal lain bisa mengganti
   origin server dan menerima kredensial tersimpan. Perlu token lokal +
   pin origin + cap body.
3. Cap body/rate limit belum merata di route JSON/upload/AI; kuota storage
   media per space belum ditegakkan (target UUID karangan).
4. Satu kunci enkripsi semua data tanpa AAD/versi kunci; rotasi
   `ASKO_STORAGE_KEY` + secret riwayat Git `.env.example` tugas owner;
   purge sesi legacy produksi perlu konfirmasi owner sudah dijalankan.
5. CSP belum ketat (script-src/connect-src) sementara API key Gemini
   turun ke browser akun sendiri.
6. Sesi 30 hari stateless, logout tidak me-revoke token curian.
7. Flag slot `off` tetap membuka permukaan darurat (lihat/deactivate/
   revoke/restore-legacy) untuk workspace yang sudah punya slot —
   disengaja sebagai safety valve, dokumentasikan ke user.
8. Dua tes gagal baseline sebelum audit ini: `connector-jobs`
   last-problem dan `flow-character` character-waiting.

## Yang terverifikasi kuat
Auth scrypt/OIDC PKCE/OAuth state, cookie httpOnly, Origin di hampir
semua write, isolasi space per akun, lease token per job, binding
fail-closed akun asing, anti-dobel job idempoten, prioritas PC di claim,
storyboard gate sebelum kredit, fallback foto tidak diklaim QC lulus,
auto-scan berkala, render menunggu saldo (bukan gagal permanen),
warning per profil, panel cek produksi, layar default mesin bekerja/VPS.
Tidak ada penyimpanan cookie/sesi, rotator diam-diam, atau flag dinyalakan.

## Temuan bisnis/produksi lain (belum diperbaiki, urut dampak)
- Rotasi berbobot memonopoli produk baru (defisit seluruh riwayat).
- Jendela 500 job: kegagalan berbayar bisa hidup lagi/draft selesai
  dijadwal ulang selamanya. Query status per draft langsung.
- Backlog storyboard menghalangi render yang sudah lulus gate; QC
  unverified tidak dicoba ulang otomatis.
- Auto-scan berlomba claim render/posting (perlu mutex jendela).
- Prioritas PC: creditsReadAt ISO dibaca sebagai number (saldo basi
  dianggap segar); claim slot melewati priorityWait; saldo rendah basi
  mengunci affinity karena umur saldo tidak dikirim.
- Posting TikTok percaya username cache sampai 1 jam; baca ulang sebelum
  upload dan sebelum Post.
- Claim hanya 100 kandidat pertama; kuota paket menghitung draft
  tersimpan bukan video/bulan; resolver target retry/PATCH/Shop tidak
  konsisten (fallback akun global, shopCreatorId belum terikat profil).

## Temuan frontend lain (belum diperbaiki)
- Storyboard: tombol tampak mati saat API 409 (error tidak ditampilkan),
  approve QC fix/fallback tanpa konfirmasi override, label mobile terpotong.
- Character Studio bisa terhapus diam-diam saat simpan profil; mode
  tanpa wajah bertabrakan karakter aktif.
- Warning per profil membuka profil aktif, bukan profil bermasalah.
- Briefing tanpa busy saat menulis caption, klik ganda tidak dicegah.
- Wizard/simulator menyesatkan dan berduplikasi; tren/hook/thumbnail A/B
  masih tampilan, belum bisa diterapkan/diukur.
- Katalog: validasi tersembunyi di details, tidak ada hapus produk/draft,
  Selesai membuang perubahan.
- Layar connector: refresh gagal mematikan layar, keyboard terjebak,
  teks terkirim dikosongkan walau gagal.
- Panel cek produksi hanya di popover; status siap bisa menyesatkan;
  slot flag off ada instruksi jalan buntu; warning tidak bisa dilipat;
  aksesibilitas skip-link/fokus dialog/themeColor.
