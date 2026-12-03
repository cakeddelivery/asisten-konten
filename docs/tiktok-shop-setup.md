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
2. Aktifkan scope yang diawali **`creator.`** untuk:
   - profil creator (*Get Creator Profile*),
   - produk toko dan showcase (*Get Shop Products*, *Get Showcase Products*),
   - unggah dan posting video belanja (*Upload Shoppable Video File*, *Post Shoppable Video*,
     *Get Shoppable Video Status*, *Pre-check Shoppable Video*).
3. Kalau ada scope yang berstatus beta atau perlu pengajuan (allowlist), ajukan dari halaman itu. Selama belum
   disetujui, Asiko tetap memposting video biasa tanpa keranjang.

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

## Cara kerjanya nanti di Asiko

1. Di **Akun & koneksi → TikTok Shop**, klik **Sambungkan TikTok Shop**. Asiko membuka
   `https://shop.tiktok.com/alliance/creator/auth?app_key=…&state=…`; creator login dan menyetujui izin.
   Creator bisa saja tidak mencentang semua izin, jadi Asiko memeriksa izin yang benar-benar diberikan.
2. Di **Produk**, pilih produk TikTok Shop dari showcase/toko (ID produk terisi otomatis).
3. Saat video diposting: unggah file → *Post Shoppable Video* dengan `product_link_info` berisi `product_id` dan
   judul anchor (kurang dari 30 karakter, tanpa tanda baca/emoji), serta `is_ai_generated: true`.
4. Asiko membaca status publikasi dan kuota posting (mis. `3/day`) yang dikembalikan TikTok.

## Batasan dari TikTok

- Kuota posting video belanja berbeda tiap akun, dan dikembalikan TikTok saat posting (contoh `3/day`).
- Pre-check video: 50 per akun creator per hari (terpisah dari kuota di aplikasi TikTok).
- Produk harus memenuhi syarat dipromosikan dan relevan dengan isi video.
- Statistik performa video (*Get Shop Video Performance*) saat ini belum tersedia untuk toko Indonesia.
