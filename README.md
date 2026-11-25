# AsKO

Website Next.js berbahasa Indonesia berdasarkan PRD AsKO v1.1.

```powershell
npm ci
npm run dev
```

Buka http://localhost:3000. Pilih ruang kerja demo untuk mengubah persona, membuat briefing, meninjau storyboard, mengedit caption, dan menyimpan jadwal WIB. Data demo tersimpan di browser.

Jalankan `npm test`, `npm run typecheck`, dan `npm run build` untuk memeriksa proyek.

Dashboard mendukung mode demo dan mode privat untuk satu pemilik. Mode privat menyimpan profil, katalog, briefing, caption, dan jadwal di SQLite dengan enkripsi AES-256-GCM. Lihat [konfigurasi ruang kerja privat](docs/private-workspace.md). Panel admin, paket, dan affiliate masih berupa simulasi. Akun tim, render, publikasi, serta transaksi produksi memerlukan implementasi lanjutan.

Di dashboard, katalog menyimpan pengetahuan produk, tujuan CTA, dan bobot rotasi. Tautan katalog dapat dipilih saat membuat briefing atau diubah dari draft yang sudah ada. Virtual Office menampilkan aktivitas simulasi dan jadwal agent. Data demo disimpan di browser.

Untuk integrasi produksi, TikTok [Upload](https://developers.tiktok.com/doc/content-posting-api-get-started-upload-content) memakai izin `video.upload` dan mengirim notifikasi agar pengguna melanjutkan publikasi di TikTok. [Direct Post](https://developers.tiktok.com/doc/content-posting-api-get-started) memakai izin `video.publish`, meminta informasi kreator dan persetujuan pengguna, serta membatasi visibilitas konten dari klien yang belum diaudit. Penautan produk dan data tren Shop perlu diverifikasi terpisah terhadap akses TikTok Shop yang dimiliki aplikasi.

Google mendokumentasikan cara melihat kredit Flow melalui [Google One dan Flow](https://support.google.com/googleone/answer/16287445). Sumber API resmi untuk membaca saldo tersebut belum terverifikasi. [Veo melalui Gemini API](https://ai.google.dev/gemini-api/docs/video) menyediakan API render video dengan penagihan Gemini API sendiri.

Ikuti [panduan penyiapan API AsKO](docs/provider-setup.md) untuk pendaftaran TikTok Sandbox dan konfigurasi Veo di Google AI Studio.
