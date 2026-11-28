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
| `POST /worker` `{action:"start", server?, password?}` | mulai. `409 worker_not_started` bila belum ada server |
| `POST /worker` `{action:"stop"}` | berhenti |

`server` (URL server AsKO, mis. `https://asistenkonten.my.id`) dan `password` (kata sandi pemilik) bisa dikirim saat `start`, atau disimpan di `%LOCALAPPDATA%\AsKO\connector\worker.json` sebagai `{"server":"...","askoPassword":"..."}` agar tidak perlu diketik ulang. File itu hanya dibaca connector; jangan di-commit.

Alur tiap siklus (15 detik): `claim` → pilih profil `READY` dengan kredit cukup → render → `heartbeat` tiap 30 detik selama bekerja → `POST /api/connector/deliver`. Caption, jadwal, dan durasi **tidak** dikirim connector: semuanya diambil server dari draft tersimpan.

**Render belum diimplementasikan.** Tanpa renderer, setiap job langsung gagal dengan kode `render_not_configured` dan **tidak ada video yang diunggah** — ini disengaja agar tidak ada video tiruan yang ikut terjadwal. Merender Flow sampai sekarang dilakukan pilot (`scripts/flow-rani-pilot.mjs`), belum oleh connector.

## Berkas

- `connector.mjs` server dan logika CDP.
- `connector-worker.mjs` loop job: klaim, pilih profil, heartbeat, kirim. Renderer dimasukkan lewat `createWorker({render})`.
- `inspect-page.js` skrip yang disuntikkan ke tab Flow. Berkas ini JavaScript biasa (satu backslash per regex); jangan pindahkan ke template literal.
- `tools/inspect-panel.mjs` + `tools/panel-page.js` diagnostik: `node tools/inspect-panel.mjs <cdpPort> --raw` mencetak teks panel akun apa adanya (hentikan connector dulu, karena keduanya memakai panel yang sama).

Butuh Node.js 22 atau lebih baru. Set `ASKO_CONNECTOR_PORT`, `ASKO_CONNECTOR_HOME`, `ASKO_CHROME_PATH` untuk mengubah default.