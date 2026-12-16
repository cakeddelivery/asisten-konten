# AsKO Local Connector

Jalankan `npm start` dari folder `connector/`, lalu buka http://127.0.0.1:8787.

- Setiap profil Flow memakai direktori Chrome terpisah; password Google tidak disimpan.
- **Buka Flow** meluncurkan Chrome profil tersebut. Login Google cukup sekali di jendela itu.
- Saldo kredit hanya muncul di dalam panel akun Flow, sehingga connector membuka panel itu, membaca angkanya, lalu menutupnya lagi. Jika Chrome berada di beranda, connector membuka proyek pertama secara otomatis (atau proyek yang disebut di `project`).
- Waktu isi ulang kredit dibaca dengan dua jenis (`creditRefreshKind`): `daily` ("Credits refresh daily at 11:21 AM") selama kredit masih ada, dan `date` ("Resets Dec 1 at 3:49 PM") setelah kredit habis.
- Profil yang Chrome-nya tidak berjalan dilaporkan `DISCONNECTED` dengan `credits: null` (saldo lama tidak dipertahankan), dan otomatis kembali `READY` setelah dibuka lagi lewat `POST /profiles/:id/open`.
- Halaman dan API diperbarui otomatis: halaman memuat ulang data tiap 5 detik, connector memeriksa ulang tiap 15 detik (`ASKO_CONNECTOR_REFRESH_MS`).

Status: `READY` (saldo terbaca), `NEEDS_LOGIN`, `NO_PROJECT`, `OPENING_PROJECT`, `NO_ACCOUNT_BUTTON`, `NO_CREDIT_LINK`, `DISCONNECTED` (Chrome profil tidak berjalan), `OPEN`.

## Profil

Profil tersimpan di `%LOCALAPPDATA%\AsKO\connector\profiles.json`. `POST /profiles` menerima:

| Kolom | Wajib | Keterangan |
|---|---|---|
| `id` | ya | `[A-Za-z0-9_-]{1,40}` |
| `email` | ya | Hanya label; akun Flow yang sebenarnya dibaca dari halaman (`account`) |
| `profileDir` | tidak | Direktori profil Chrome yang sudah ada (harus absolut). Tanpa ini: `%LOCALAPPDATA%\AsKO\connector\chrome-profiles\<id>` |
| `cdpPort` | tidak | Port CDP. Tanpa ini: `9400 + indeks`. Tidak boleh sama dengan port connector atau profil lain |
| `project` | tidak | `/project/<id>` atau nama proyek yang dibuka saat di beranda |

`sesi-a` dan `sesi-b` memakai direktori profil pilot Flow yang sudah login, jadi tidak perlu login ulang.

## API

- `GET /` halaman status. `GET /health` ringkasan (`id`, `status`, `credits`, `account`, `lastSeen`).
- `GET /profiles` profil lengkap. `POST /refresh` memaksa pemeriksaan ulang dan menunggunya selesai.
- `POST /profiles/:id/open` meluncurkan Chrome untuk profil itu.
- `GET /pick?credits=N` profil `READY` dengan kredit >= N, saldo terbanyak dahulu; `404 no_profile` jika tidak ada.

`GET` tidak menunggu pemeriksaan selesai (selalu beberapa milidetik) dan mengembalikan nilai terakhir yang diketahui.

## Worker job (dari server AsKO)

Worker mengambil job render dari server AsKO, memilih profil dari pool lokal, merender, lalu mengirim klipnya ke server.

| Endpoint | Keterangan |
|---|---|
| `GET /worker` | status: `running`, `configured`, `busy`, `lastError`, `handled`, `failed` |
| `POST /worker` `{action:"start", server?, password?, limit?}` | mulai. `limit` = berhenti sendiri setelah sekian video terkirim. `409 worker_not_started` bila belum ada server |
| `POST /worker` `{action:"stop"}` | berhenti |

`server` (URL server AsKO, mis. `https://asistenkonten.my.id`) dan `password` (kata sandi pemilik) bisa dikirim saat `start`, atau disimpan di `%LOCALAPPDATA%\AsKO\connector\worker.json` sebagai `{"server":"...","askoPassword":"..."}` agar tidak perlu diketik ulang. File itu hanya dibaca connector; jangan di-commit.

`ASKO_WORKER_LIMIT=N` saat `npm start` memberi batas yang sama untuk worker yang mulai otomatis dari `worker.json` (mis. `1` untuk uji yang hanya boleh memakai kredit satu video).

Alur tiap siklus (15 detik): `claim` → pilih profil `READY` dengan kredit cukup → render → `heartbeat` tiap 30 detik selama bekerja → `POST /api/connector/deliver`. Caption, jadwal, dan durasi **tidak** dikirim connector: semuanya diambil server dari draft tersimpan.

## Renderer Flow

Renderer (`flow-renderer.mjs`) sudah terpasang di worker dan aktif bila `renderer.json` menunjuk ke pilot Flow. Berkas ini disimpan di folder data connector (`%LOCALAPPDATA%\AsKO\connector\renderer.json`), dibaca sekali saat connector mulai, jadi **restart connector** sesudah mengubahnya:

```json
{"pilot":"C:\\path\\ke\\flow-mcp","output":"C:\\path\\ke\\flow-mcp-out","character":""}
```

| Kolom | Keterangan |
|---|---|
| `pilot` | Folder pilot Flow (MCP) yang berisi `package.json` dan `dist/index.js`, lengkap dengan `@modelcontextprotocol/sdk`. Pilot ini bukan bagian repo ini. Tanpa kolom ini job gagal dengan kode `pilot_not_configured` |
| `output` | Folder tujuan file klip dari Flow (`FLOW_MCP_OUTPUT`) |
| `character` | Opsional, nama karakter Flow. Tidak mengubah jenis suara; suara ikut profil akun (`brief.voice`) |

Alur satu job: rencana adegan dari brief (`flow-prompt.mjs`, maksimal 4 klip) → pilot menempel ke Chrome profil terpilih lewat port CDP-nya → `flow_status` membaca saldo, job ditolak bila kredit kurang (`insufficient_credits`) → `flow_generate` dengan batas `max_credits` per adegan → `flow_wait` sampai selesai → klip dibaca dari disk dan dikirim ke server bersama biaya kredit **yang sebenarnya dilaporkan Flow** (`billing`). Bila Flow menolak sebuah adegan karena kebijakan, hanya adegan itu yang diulang satu kali dengan kata-kata lebih netral; klip yang sudah jadi dipertahankan.

Bila render gagal, job dilaporkan `fail` dengan kode singkat (mis. `flow_not_ready`, `flow_render_timeout`, `flow_policy_refused`) dan kredit yang sudah terpakai tetap tercatat. Tidak ada video tiruan yang pernah diunggah. Skrip `scripts/flow-rani-pilot.mjs` tetap bisa dipakai untuk uji manual.

Tes renderer berjalan tanpa Chrome atau Flow (`npm test`); render sungguhan hanya bisa dicoba di mesin yang memiliki Chrome, login Flow, dan pilot. Langkah setup dan uji render sekali jalan (`node tools/render-once.mjs`, tambah `--yes` untuk render sungguhan): [docs/flow-renderer-setup.md](../docs/flow-renderer-setup.md).

## Posting TikTok lewat Chrome (TikTok Studio)

Akun TikTok yang sudah login di jendela Chrome connector (mis. `vps-1` di VPS) dipakai untuk posting tanpa API TikTok:

- Connector membaca akun yang login (hanya username publik) ±90 detik setelah menyala, lalu setiap 6 jam, dan
  melaporkannya ke Asiko. Akun itu muncul di Pengaturan → TikTok dengan tanda **Chrome VPS**. Baca ulang sekarang:
  `curl -X POST http://127.0.0.1:8787/tiktok`. Bila username tidak terbaca, isi `tiktokUsername` di `profiles.json`
  (atau `ASKO_TIKTOK_USERNAME` untuk jendela pertama).
- Saat jam posting tiba, worker mengambil video (`claim_post`), membuka tab TikTok Studio di jendela itu, mengunggah,
  menunggu TikTok selesai memproses, mengetik caption huruf demi huruf, memilih siapa yang bisa menonton, menautkan
  produk (bila "keranjang kuning" aktif di Produksi profil), lalu menekan Post. Semua klik memakai gerakan mouse dan
  jeda acak. Tab ditutup lagi dan tab Flow dikembalikan ke depan.
- Posting tidak pernah berjalan bersamaan dengan render. Antara dua posting satu akun minimal 15 menit, paling banyak
  12 posting per 24 jam (`ASIKO_BROWSER_POST_DAILY_MAX` di server).
- Gagal sebelum Post ditekan: dicoba lagi 20 menit kemudian (maksimal 3 kali). Gagal atau terputus sesudah Post:
  tidak diulang sendiri (bisa saja sudah tayang) dan muncul sebagai "Posting berhenti" dengan tombol "Coba posting
  lagi". Screenshot halaman saat gagal disimpan di `post-debug/`.
- Tes cepat: Pengaturan → TikTok → Pengaturan lanjutan akun → unggah MP4 dan pilih waktu; connector mempostingnya
  sebagai **Hanya saya**.

## Berkas

- `connector.mjs` server dan logika CDP.
- `profiles-store.mjs` baca/tulis `profiles.json`: ditulis ke file sementara lalu diganti (disk penuh tidak mengosongkan file), salinan terakhir disimpan sebagai `profiles.json.bak` dan dipakai bila file utama rusak.
- `connector-worker.mjs` loop job: klaim, pilih profil, heartbeat, kirim. Renderer dimasukkan lewat `createWorker({render})`.
- `inspect-page.js` skrip yang disuntikkan ke tab Flow. Berkas ini JavaScript biasa (satu backslash per regex); jangan pindahkan ke template literal.
- `tools/inspect-panel.mjs` + `tools/panel-page.js` diagnostik: `node tools/inspect-panel.mjs <cdpPort> --raw` mencetak teks panel akun apa adanya (hentikan connector dulu, karena keduanya memakai panel yang sama).

Butuh Node.js 22 atau lebih baru. Set `ASKO_CONNECTOR_PORT`, `ASKO_CONNECTOR_HOME`, `ASKO_CHROME_PATH` untuk mengubah default.
`ASKO_FLOW_ACCOUNT_LIMIT` mengatur berapa nomor akun Google (`/u/0/` sampai batas itu) yang dipindai di satu window Flow; default 30 dan maksimum 100. Saat scan ulang, saldo dan waktu refresh akun yang masih login dipertahankan, jadi daftar banyak akun tidak kehilangan metadata yang belum terbaca lagi.
Penjaga sumber daya connector menahan pekerjaan render/posting BARU sebelum mesin tidak responsif; pekerjaan yang sedang jalan tidak dihentikan. Laporan status per mesin membawa RAM, swap, disk, jumlah jendela Chrome terbuka, dan alasan penahanan. Ambang bawaan untuk VPS 4 GB: RAM tersedia di bawah 512 MB atau RAM terpakai 92%, swap terpakai 80%, disk kosong di bawah 1 GB atau disk terpakai 95%, dan maksimal 1 jendela produksi aktif bersamaan. Atur lewat `ASKO_RAM_AVAILABLE_MIN_MB`, `ASKO_RAM_USED_MAX_PERCENT`, `ASKO_SWAP_USED_MAX_PERCENT`, `ASKO_DISK_FREE_MIN_GB`, `ASKO_DISK_USED_MAX_PERCENT`, `ASKO_MAX_ACTIVE_WINDOWS`; `ASKO_RESOURCE_GUARD=0` mematikan penahanan (laporan tetap dikirim).
## Layar connector (lihat dan pakai jendela Chrome dari dashboard)

Di popup status (chip di kanan atas dashboard) ada tombol **Lihat progres render** / **Lihat layar / tambah akun Flow**.
Tombol itu membuka `/dashboard/layar`: gambar langsung jendela Chrome connector (sekitar 1 gambar per detik), tanpa VNC
atau tunnel SSH. Connector hanya menghubungi server Asiko (`/api/connector/screen`), jadi tidak ada port yang dibuka.

- **Melihat** selalu boleh, juga saat merender atau memposting (klik dan ketik ditolak selama itu).
- **Mengendalikan**: klik gambar, ketik langsung (di HP lewat kolom "Ketik di sini"). Selama itu connector tidak
  mengambil render atau posting baru, dan pemeriksaan akun Flow tidak menyentuh tab. Tekan **Selesai** (atau tunggu
  3 menit tanpa aktivitas / tutup halaman) agar connector bekerja lagi; tab Flow otomatis dibawa ke depan.
- **Tambah akun Google (Flow)** membuka halaman "tambah akun" Google yang kembali ke Flow. Setelah login, tekan
  **Pindai akun Flow**.
- Hanya halaman yang sudah ditentukan yang bisa dibuka dari dashboard (Flow, tambah akun Google, TikTok Studio); alamat
  bebas tidak diteruskan. Gambar dan ketikan tidak disimpan di server.
- `ASKO_SCREEN=0` mematikan fitur ini di connector.
