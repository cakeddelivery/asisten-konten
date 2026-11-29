# Gemini di Asiko

Setiap akun menyambungkan **API key Gemini miliknya sendiri** (dari Google AI Studio) di
**Akun & koneksi → AI Gemini**. Asiko tidak memakai satu key bersama, jadi batas pemakaian dan biaya selalu mengikuti
akun Google pemilik key. Key dicek ke Google saat disimpan, disimpan terenkripsi (`ASKO_STORAGE_KEY`) di tabel
`ai_key`, dan tidak pernah dikirim balik ke browser. Super Admin dan login `owner` berbagi satu key (ruang `admin`).

## Yang dikerjakan Gemini setelah key tersambung

| Agent | Tugas | Model |
|---|---|---|
| Raka | Ide video dari tren yang sedang ramai, lewat Google Search (grounding). Sumbernya ikut ditampilkan. | Model menulis |
| Sari | Caption dan hashtag saat brief disimpan | Model menulis |
| Bima | Kalimat lisan dan fakta produk untuk adegan video | Model menulis |
| Karakter | Gambar karakter dari prompt, dan membaca ciri-ciri wajah dari foto | Model gambar + model menulis |
| Foto Tim AI | Potret keenam agent (Super Admin, menu Branding Asiko) | Model gambar |

Daftar model diambil langsung dari key itu, diurutkan dari yang paling kuat. Model awal adalah Flash karena paling
andal untuk key gratis; pengguna bisa memilih model Pro. Tanpa key, Sari dan Bima memakai template bawaan (atau
copywriter server untuk Super Admin bila `ASKO_AI_API_KEY` diisi), dan Raka serta pembuatan karakter dari prompt
meminta pengguna menyambungkan Gemini.

## Karakter

Menu **Karakter** (paket Pro dan Business) membuat karakter tanpa membuka Google Flow:

- **Buat dengan Gemini**: gambaran singkat → potret realistis wajah Indonesia → Gemini menulis ciri-cirinya.
- **Upload dari galeri**: foto diperkecil di browser (maks. 1024 px), pengguna menyatakan punya izin memakai wajah itu.
  Ciri-ciri ditulis Gemini dari foto, atau diketik sendiri bila Gemini belum tersambung.

Satu karakter aktif per akun. Untuk produksi (ruang `admin`), karakter aktif menentukan suara (perempuan/laki-laki) dan
ciri-cirinya dimasukkan ke setiap adegan Flow, sehingga orang yang sama tampil dari hook sampai ajakan. Foto disimpan
terenkripsi di tabel `asiko_character`. Connector di PC perlu versi terbaru (`git pull` lalu jalankan ulang).
