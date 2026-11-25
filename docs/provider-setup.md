# Menyiapkan API resmi untuk AsKO

## TikTok

1. Di Sandbox AsKO, tambahkan akun uji di **Sandbox settings → Target users**. Aktifkan **Login Kit** untuk Web dan scope `user.info.basic`.
2. Di **Login Kit**, daftarkan redirect URI persis `https://asistenkonten.my.id/api/integrations/tiktok/callback`, lalu klik **Apply changes**. [Login Kit Web](https://developers.tiktok.com/doc/login-kit-web) · [Sandbox](https://developers.tiktok.com/docs/en/add-a-sandbox)
3. Di server AsKO, aktifkan mode privat dengan empat variabel `ASKO_*` di template. Isi `TIKTOK_CLIENT_KEY` dan `TIKTOK_CLIENT_SECRET` dengan kredensial Sandbox, dan isi `TIKTOK_REDIRECT_URI` dengan URL yang sama seperti di portal. `ASKO_PRIVATE_ORIGIN` harus persis `https://asistenkonten.my.id`. Simpan kredensial hanya di server. Deploy build terbaru dan muat ulang layanan AsKO agar konfigurasi terbaca.
4. Buka **Pengaturan → Integrasi → Sambungkan TikTok** dari ruang kerja privat. Masuk dengan akun uji dan beri izin. Dashboard akan menampilkan **Terhubung** setelah token tersimpan terenkripsi di database AsKO.

Untuk tahap berikutnya, [Content Posting API Upload](https://developers.tiktok.com/doc/content-posting-api-get-started-upload-content) memakai `video.upload` dan pengguna menyelesaikan publikasi melalui TikTok. [Direct Post](https://developers.tiktok.com/doc/content-posting-api-get-started) memakai `video.publish` dan klien yang belum diaudit hanya dapat memublikasikan secara privat. Akses produk dan data TikTok Shop memerlukan integrasi tersendiri.

## Google Flow dan render Veo

Dokumentasi Google Flow menjelaskan penggunaan aplikasi dan saldo kredit melalui antarmuka Flow. API publik untuk mengakses proyek atau saldo kredit Flow belum terverifikasi. Untuk render otomatis dari server AsKO, jalur resmi Google adalah **Veo melalui Gemini API**, dengan kuota dan penagihan proyek Google Cloud tersendiri. Jika tujuannya memakai kredit Flow yang sudah kamu miliki, render di Flow, lalu unduh videonya untuk digunakan di AsKO. [Kredit Flow](https://support.google.com/flow/answer/16526234) · [Gemini API untuk video](https://ai.google.dev/gemini-api/docs/video)

1. Buka [Google AI Studio](https://aistudio.google.com/apikey), pilih atau impor proyek Google Cloud yang akan dipakai AsKO, lalu buat **Authorization API key**. Simpan sebagai `GEMINI_API_KEY` di server. [Panduan API key](https://ai.google.dev/gemini-api/docs/api-key)
2. Periksa model Veo yang tersedia bagi proyek dan biayanya sebelum mengaktifkan paket berbayar Gemini API yang mendukungnya. [Harga](https://ai.google.dev/gemini-api/docs/pricing) · [Penagihan](https://ai.google.dev/gemini-api/docs/billing)
3. Setelah integrasi server tersedia, uji satu video dengan materi contoh. Verifikasi bahwa operasi render selesai serta hasilnya dapat diunduh dan diputar. Catat penggunaan pada proyek Google Cloud.

Salin `.env.example` ke `.env.local` jika menyiapkan pengembangan lokal. Jangan kirim secret atau API key melalui chat. Koneksi TikTok hanya tersedia di ruang kerja privat yang telah dikonfigurasi.
