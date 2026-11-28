# Akun pengguna, login Google, dan Super Admin

Setiap orang yang membuka dashboard wajib masuk. Pendaftaran hanya lewat akun Google (email terverifikasi).
Setelah login Google pertama, pengguna mengisi **form identitas**: nama lengkap, nomor WhatsApp aktif, username
(dibuat dari nama email, boleh diubah), dan kata sandi (minimal 8 karakter, berisi huruf dan angka). Setelah itu
mereka bisa masuk dengan Google atau dengan username/email + kata sandi.

## Variabel server baru

| Variabel | Isi |
|---|---|
| `GOOGLE_CLIENT_ID` | Client ID OAuth Google (jenis *Web application*). |
| `GOOGLE_CLIENT_SECRET` | Client secret pasangannya. Simpan hanya di server. |
| `ASIKO_SUPER_ADMIN_EMAILS` | Email Google Super Admin, dipisah koma. Peran Super Admin hanya bisa datang dari sini. |

Variabel lama (`ASKO_PRIVATE_ORIGIN`, `ASKO_PRIVATE_PASSWORD`, `ASKO_STORAGE_KEY`, `ASKO_DB_PATH`) tetap dipakai.
Login lama `owner` + `ASKO_PRIVATE_PASSWORD` tetap berfungsi sebagai pintu darurat Super Admin, dan Asiko Connector
tetap memakai kata sandi itu.

## Membuat OAuth client Google

1. Buka Google Cloud Console → **APIs & Services → OAuth consent screen**. Pilih *External*, isi nama aplikasi
   "Asiko", email dukungan, dan domain `asistenkonten.my.id`. Scope cukup `openid`, `email`, `profile`.
   Selama status *Testing*, hanya email yang didaftarkan sebagai *test user* yang bisa login; klik **Publish app**
   agar semua orang bisa mendaftar.
2. **Credentials → Create credentials → OAuth client ID → Web application.**
   - Authorized JavaScript origins: `https://asistenkonten.my.id`
   - Authorized redirect URIs: `https://asistenkonten.my.id/api/auth/google/callback`
3. Salin Client ID dan Client secret ke `.env.production.local` di server, lalu restart layanan.

## Peran dan data

- **Super Admin** (email di `ASIKO_SUPER_ADMIN_EMAILS`): semua fitur Business, ruang kerja produksi yang sudah ada
  (TikTok, Google Flow, antrean render), serta menu **Pengguna**, **Laporan**, dan **Branding Asiko**.
- **Pengguna**: ruang kerja sendiri (profil bisnis, produk, briefing, caption, jadwal), paket Free saat mendaftar.
  Koneksi TikTok, render Flow, dan posting otomatis masih berjalan di sisi Super Admin.
- Paket bisa diberikan gratis (dengan atau tanpa batas waktu) atau dicatat sebagai pembayaran dari menu Pengguna.
  Pembayaran otomatis masuk ke Laporan sebagai pemasukan.
- Data akun ada di tabel `app_user`, ruang kerja pengguna di `user_workspace`, catatan keuangan di `ledger`
  (semua di database `ASKO_DB_PATH`). Ruang kerja Super Admin tetap di tabel `workspace`.
