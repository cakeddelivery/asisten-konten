# Menyiapkan API resmi untuk AsKO

## TikTok

### Pengembangan lokal dan tombol sambungkan yang tidak muncul

AsKO hanya menampilkan aksi sambungkan di ruang kerja privat. Status **Perlu konfigurasi Login Kit TikTok** berarti kredensial TikTok Developer belum terpasang, bukan akun TikTok Anda salah.

TikTok Login Kit untuk Web mensyaratkan redirect URI absolut dengan HTTPS, didaftarkan persis pada konfigurasi Login Kit. URL pengembangan `http://127.0.0.1:3000` bukan callback OAuth yang valid. Gunakan domain HTTPS development yang stabil atau tunnel HTTPS. Daftarkan callback persis:

`https://<domain-https-anda>/api/integrations/tiktok/callback`

Kemudian set `ASKO_PRIVATE_ORIGIN` ke origin HTTPS itu (tanpa path), dan set `TIKTOK_REDIRECT_URI` ke origin + callback path yang sama. Tambahkan client key/secret dari aplikasi TikTok Developer ke `.env.local` server-side, jangan ke client/browser. Restart Next.js sesudah mengubah env.

Di TikTok for Developers, aktifkan **Login Kit for Web**. Untuk pengiriman video juga tambahkan **Content Posting API**, aktifkan Direct Post configuration, minta scope `video.publish`, lalu tambahkan akun uji ke target users/Sandbox bila masih dalam Sandbox. `video.upload` hanya mengirim video ke inbox untuk ditinjau; Direct Post membutuhkan `video.publish`. Klien yang belum diaudit hanya boleh memposting privat sesuai batasan TikTok. AsKO tidak dapat membuat/menyetujui aplikasi developer atau mengisi client secret tanpa akses pemilik aplikasi.

Tombol **Periksa login TikTok** pada status belum dikonfigurasi akan menampilkan variabel/redirect yang masih kurang. Sesudah config siap, tombol berubah menjadi **Sambungkan TikTok** dan membuka OAuth.

Video Flow tidak akan masuk antrean render-post apabila Direct Post TikTok belum siap; ini disengaja agar kredit Flow tidak terpakai lalu job gagal karena tidak ada tujuan posting. Sambungkan TikTok dan pastikan Direct Post privat diizinkan sebelum menekan render.

### Jika sudah terhubung tapi @username belum muncul

1. Buka **Pengaturan → Integrasi** di AsKO. Kalau tombolnya masih **Ganti akun**, minta pengelola server memasang versi AsKO yang memuat fitur username dan unggah video. Setelah deploy, muat ulang halaman. Tombol untuk akun yang sudah terhubung akan berbunyi **Sambungkan ulang atau ganti akun**. Koneksi yang ada bisa dibiarkan aktif selama menunggu deploy.
2. Buka [TikTok for Developers](https://developers.tiktok.com/) → **Manage apps** → aplikasi **AsKO** → **Sandbox**. Pilih Sandbox yang dipakai server. Di **Scopes**, tambahkan `user.info.profile` dan pertahankan `user.info.basic`. Build ini juga meminta `video.upload`, jadi tambahkan **Content Posting API** dan scope tersebut. Pastikan akun yang ingin dipakai tercantum di **Sandbox settings → Target users**, lalu klik **Apply changes**. Jika scope atau produk tidak tersedia, catat pilihan yang terlihat di Sandbox sebelum mencoba menyambungkan ulang. [Panduan Sandbox](https://developers.tiktok.com/docs/en/add-a-sandbox)
3. Kembali ke AsKO, klik **Sambungkan ulang atau ganti akun**, pilih akun uji yang sama, dan setujui izin yang diminta. Setelah kembali ke AsKO, cek apakah baris **Akun TikTok** menampilkan `@username`. Status **Terhubung** menunjukkan login selesai. Username bergantung pada izin profil yang diberikan dan data yang dikembalikan TikTok. [TikTok User Info API](https://developers.tiktok.com/doc/tiktok-api-v2-get-user-info)

### Penyiapan awal

1. Di Sandbox AsKO, tambahkan akun uji di **Sandbox settings → Target users**. Aktifkan **Login Kit** untuk Web, **Content Posting API** untuk Upload, dan scope `user.info.basic`, `user.info.profile`, serta `video.upload`.
2. Di **Login Kit**, daftarkan redirect URI persis `https://asistenkonten.my.id/api/integrations/tiktok/callback`, lalu klik **Apply changes**. [Login Kit Web](https://developers.tiktok.com/doc/login-kit-web) · [Sandbox](https://developers.tiktok.com/docs/en/add-a-sandbox)
3. Di server AsKO, aktifkan mode privat dengan empat variabel `ASKO_*` di template. Isi `TIKTOK_CLIENT_KEY` dan `TIKTOK_CLIENT_SECRET` dengan kredensial Sandbox, dan isi `TIKTOK_REDIRECT_URI` dengan URL yang sama seperti di portal. `ASKO_PRIVATE_ORIGIN` harus persis `https://asistenkonten.my.id`. Simpan kredensial hanya di server. Deploy build terbaru dan muat ulang layanan AsKO agar konfigurasi terbaca.
4. Buka **Pengaturan → Integrasi → Sambungkan TikTok** dari ruang kerja privat. Masuk dengan akun uji dan beri izin. Dashboard akan menampilkan **Terhubung** setelah token tersimpan terenkripsi di database AsKO.

5. Jika akun sudah terhubung, pilih **Sambungkan ulang atau ganti akun** dan berikan izin baru. Pastikan panel menampilkan `@username`, lalu pilih video MP4 maksimal 32 MB dan klik **Kirim ke TikTok**. Setelah TikTok menerima file, buka notifikasi di aplikasi TikTok untuk meninjau dan menerbitkannya. Jika server memakai reverse proxy, pastikan batas ukuran request untuk endpoint upload mendukung 32 MB. [Content Posting API Upload](https://developers.tiktok.com/doc/content-posting-api-get-started-upload-content)

## Google Flow dan render Veo

Dokumentasi Google Flow menjelaskan penggunaan aplikasi dan saldo kredit melalui antarmuka Flow. API publik untuk mengakses proyek atau saldo kredit Flow belum terverifikasi. Untuk render otomatis dari server AsKO, jalur resmi Google adalah **Veo melalui Gemini API**, dengan kuota dan penagihan proyek Google Cloud tersendiri. Jika tujuannya memakai kredit Flow yang sudah kamu miliki, render di Flow, lalu unduh videonya untuk digunakan di AsKO. [Kredit Flow](https://support.google.com/flow/answer/16526234) · [Gemini API untuk video](https://ai.google.dev/gemini-api/docs/video)

1. Buka [Google AI Studio](https://aistudio.google.com/apikey), pilih atau impor proyek Google Cloud yang akan dipakai AsKO, lalu buat **Authorization API key**. Simpan sebagai `GEMINI_API_KEY` di server. [Panduan API key](https://ai.google.dev/gemini-api/docs/api-key)
2. Periksa model Veo yang tersedia bagi proyek dan biayanya sebelum mengaktifkan paket berbayar Gemini API yang mendukungnya. [Harga](https://ai.google.dev/gemini-api/docs/pricing) · [Penagihan](https://ai.google.dev/gemini-api/docs/billing)
3. Setelah integrasi server tersedia, uji satu video dengan materi contoh. Verifikasi bahwa operasi render selesai serta hasilnya dapat diunduh dan diputar. Catat penggunaan pada proyek Google Cloud.

Salin `.env.example` ke `.env.local` jika menyiapkan pengembangan lokal. Jangan kirim secret atau API key melalui chat. Koneksi TikTok hanya tersedia di ruang kerja privat yang telah dikonfigurasi.
