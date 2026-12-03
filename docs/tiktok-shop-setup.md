# Daftar TikTok Shop Partner Center (video dengan keranjang kuning)

Asiko memposting video dengan keranjang kuning (product anchor) lewat **Shoppable Content Posting API** milik
TikTok Shop. API ini terpisah dari app TikTok for Developers yang sudah dipakai sekarang, jadi perlu app baru di
**TikTok Shop Partner Center**. Panduan ini dirangkum dari dokumentasi resmi Partner Center (Desember 2026):
*Create your app*, *Authorization overview*, *Creator authorization guide*, dan *Shoppable video Integration Solutions*.

## Yang perlu disiapkan dulu

- **Akun TikTok yang sudah menjadi creator TikTok Shop** (affiliate) di Indonesia, atau akun **marketing / official
  account** sebuah toko TikTok Shop. Akun TikTok biasa tidak bisa memberi izin. Region creator harus sama dengan
  market app (Indonesia).
- **Data usaha** untuk pendaftaran developer (nama usaha atau perorangan, email, nomor telepon; dokumen bisa diminta
  sesuai jenis pendaftaran).
- Alamat callback Asiko (sudah disiapkan namanya, dibangun di tahap berikutnya):
  - Redirect URL: `https://asistenkonten.my.id/api/integrations/tiktok-shop/callback`
  - Webhook URL (opsional, untuk hasil pre-check video): `https://asistenkonten.my.id/api/integrations/tiktok-shop/webhook`

## Langkah 1: Buat akun developer

1. Buka **https://partner.tiktokshop.com** (Partner Center untuk pasar di luar AS; jangan `partner.us.tiktokshop.com`).
2. Klik **Join now**, lalu daftar/masuk.
3. Pilih jenis partner **App developer (ISV)**, karena Asiko adalah aplikasi yang dipakai banyak seller dan creator.
   Kalau hanya untuk toko Anda sendiri, pilihan *For TikTok Shop Seller* (seller developer) juga bisa, tapi untuk
   creator/affiliate pilih App developer.
4. Isi profil dan data kualifikasi untuk market **Indonesia**, lalu kirim. Tunggu sampai akun developer disetujui
   (statusnya tampil di profil Partner Center).

## Langkah 2: Buat app

1. Di Partner Center buka **App & Service** → **Create app & service**.
2. **App type: Custom.** App custom dibagikan lewat link izin pribadi dan biasanya tidak perlu review listing,
   kecuali kategori *Connector* atau sudah dipakai 25 seller atau lebih. (Kalau nanti ingin tampil di App Store
   TikTok Shop, bisa dibuat Public dan melewati review.)
3. **Service category:** pilih kategori konten/marketing yang tersedia (bukan *Connector*, karena Asiko tidak
   menyinkronkan pesanan/stok).
4. **Default name:** `Asiko`. Logo opsional (pakai logo Asiko).
5. **Market: Indonesia**, **Seller type: Local**.
6. Nyalakan **Enable API**.
7. **Redirect URL:** `https://asistenkonten.my.id/api/integrations/tiktok-shop/callback` (harus sama persis, tanpa
   garis miring di akhir). **Webhook URL** boleh dikosongkan dulu.
8. Klik **Create**.

## Langkah 3: Aktifkan izin creator

1. Buka app tadi → **Manage API**.
2. Aktifkan scope **Content Posting (`creator.video.write`)**. Menurut referensi API, scope ini sudah cukup untuk
   semua yang dipakai Asiko: profil creator, produk showcase, unggah video, posting video belanja, dan status video.
   (Opsional: *Read Showcase Products* `creator.showcase.read` dan *Affiliate Information* `creator.affiliate.info`.)
3. Kalau scope berstatus beta atau perlu pengajuan (allowlist), ajukan dari halaman itu. Selama belum disetujui,
   Asiko tetap memposting video biasa tanpa keranjang.

## Langkah 4: Simpan kunci app ke server Asiko

Di halaman detail app, bagian **Credentials**, ada **App key** dan **App secret**.

- **Jangan kirim App secret lewat chat atau screenshot.**
- Simpan di VPS, di file `.env.production.local` rilis yang aktif, dengan perintah yang tidak menampilkan isinya
  (dijalankan di VPS):

```bash
R=$(systemctl show asko -p WorkingDirectory --value); read -p "App key: " k; read -s -p "App secret: " s; echo; printf 'TIKTOK_SHOP_APP_KEY=%s\nTIKTOK_SHOP_APP_SECRET=%s\nTIKTOK_SHOP_REDIRECT_URI=https://asistenkonten.my.id/api/integrations/tiktok-shop/callback\n' "$k" "$s" >> "$R/.env.production.local"; unset k s; echo "tersimpan di $R"
```

App key boleh dikirim ke chat (bukan rahasia), App secret tidak.

## Langkah 5: Uji dengan akun test (opsional tapi disarankan)

Partner Center menyediakan toko pengembangan: **Development Kits → Development Shops**. Buat akun TikTok baru yang
belum pernah berbelanja, tautkan sebagai *Test Account*, lalu undang sebagai *Marketing Account* dari Seller Center
toko pengembangan itu. Undangan harus diterima di aplikasi TikTok (Inbox → System notifications) dalam 48 jam.

## Cara memakainya di Asiko

1. **Akun & koneksi → TikTok Shop → Sambungkan TikTok Shop.** Creator login di TikTok dan menyetujui izin
   (pastikan *Content Posting* dicentang). Akun muncul di daftar beserta jenisnya (creator affiliate, akun marketing,
   atau akun resmi toko).
2. **Lihat produk** pada akun itu → **Salin ID** produk yang mau dipromosikan. Tempel di **Produk → produk →
   Pengaturan lanjutan → ID TikTok Shop**.
3. **Akun & koneksi → Produksi profil →** centang **Posting dengan keranjang kuning** dan pilih akun TikTok Shop-nya.
4. Selesai. Pada jam posting, video yang produknya punya ID TikTok Shop diunggah lewat TikTok Shop dan diposting
   dengan keranjang kuning (judul anchor dibuat otomatis dari nama produk, kurang dari 30 karakter, tanpa tanda
   baca/emoji, dan ditandai konten AI). Asiko membaca status tayangnya dari TikTok Shop.

**Penting: video dengan keranjang kuning langsung tayang PUBLIK.** API TikTok Shop tidak punya pilihan privat. Video
tanpa ID produk, atau profil yang tidak mengaktifkan keranjang kuning, tetap diposting lewat jalur biasa (privat
sampai app TikTok lolos audit).

Bila posting lewat TikTok Shop gagal (mis. produk tidak memenuhi syarat atau kuota harian habis), video tidak
dialihkan diam-diam: statusnya ditandai *review* dengan kode `shop_…` di Jadwal, supaya bisa dicek.

## Batasan dari TikTok

- Kuota posting video belanja berbeda tiap akun, dan dikembalikan TikTok saat posting (contoh `3/day`).
- Pre-check video: 50 per akun creator per hari (terpisah dari kuota di aplikasi TikTok).
- Produk harus memenuhi syarat dipromosikan dan relevan dengan isi video.
- Statistik performa video (*Get Shop Video Performance*) saat ini belum tersedia untuk toko Indonesia.
