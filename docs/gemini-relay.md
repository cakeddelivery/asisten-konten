# Relay Gemini (agar server Asiko bisa memakai Gemini)

Google menolak lokasi server Asiko untuk Gemini API ("User location is not supported"). Akibatnya Gemini hanya
bekerja dari browser Anda, dan **Autopilot** (yang berjalan di server tanpa browser) memakai penulis cadangan.
Relay di Cloudflare Workers (gratis, 100.000 permintaan per hari) meneruskan permintaan Gemini dari server Asiko
lewat wilayah yang didukung.

## Cara termudah: lewat connector (tanpa Cloudflare)

Connector versi terbaru (di VPS atau PC Anda di Indonesia) meneruskan permintaan Gemini dari server Asiko ke Google
dari lokasinya sendiri. Tidak ada port yang dibuka dan tidak ada yang perlu diatur:

1. Pasang ulang connector di VPS/PC dengan perintah pasang yang biasa.
2. Dashboard → **Akun & koneksi → AI Gemini → Coba lagi dari server**. Selama connector menyala, Asiko juga mencoba
   sendiri setiap 10 menit.

Matikan di connector dengan `ASKO_GEMINI_RELAY=0`, atau di server dengan `ASIKO_GEMINI_VIA_CONNECTOR=0`. Bila
`ASIKO_GEMINI_BASE` diisi, relay di alamat itu yang dipakai.

## Cara lain: relay Cloudflare

### 1. Buat rahasia relay

Di server Asiko:

```bash
openssl rand -hex 16
```

Simpan hasilnya (32 huruf/angka). Ini `RAHASIA` di langkah berikut.

### 2. Buat Worker di Cloudflare

1. Masuk ke dash.cloudflare.com (daftar gratis bila belum punya akun).
2. **Workers & Pages → Create → Create Worker**. Beri nama `asiko-gemini`, lalu **Deploy**.
3. **Edit code**: hapus isinya, tempel seluruh isi `docs/gemini-relay-worker.js`, lalu **Deploy**.
4. **Settings → Variables and Secrets → Add**: tipe **Secret**, nama `RELAY_SECRET`, nilai `RAHASIA`. Simpan dan deploy.
5. Catat alamat Worker, misalnya `https://asiko-gemini.namaanda.workers.dev`.

### 3. Isi alamat relay di server Asiko

Di server Asiko (ganti `ALAMAT` dan `RAHASIA`):

```bash
D=$(systemctl show asko -p WorkingDirectory --value); grep -v '^ASIKO_GEMINI_BASE=' "$D/.env.production.local" > /tmp/env.$$ && echo 'ASIKO_GEMINI_BASE=ALAMAT/RAHASIA/v1beta' >> /tmp/env.$$ && cp /tmp/env.$$ "$D/.env.production.local" && rm /tmp/env.$$ && sudo systemctl restart asko && sleep 8 && systemctl is-active asko
```

Deploy berikutnya ikut membawa pengaturan ini (R2 menyalin `.env.production.local` dari rilis lama).

### 4. Pindahkan Gemini kembali ke server

Dashboard → **Akun & koneksi → AI Gemini → Coba lagi dari server**. Bila berhasil, tulisan "Gemini dipanggil dari
browser" hilang dan Autopilot menulis caption serta naskah dengan Gemini. Asiko juga mencoba sendiri setiap 6 jam.

Bila Google masih menolak lokasi lewat relay, Cloudflare kemungkinan meneruskan dari kota yang tidak didukung.
Kirim pesan galatnya ke pengelola Asiko.
