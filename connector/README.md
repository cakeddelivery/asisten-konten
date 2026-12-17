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

## Urutan deploy connector + web (lease token)

Versi connector dan web yang membawa lease token per claim **tidak** boleh
dicampur sembarangan. Urutan yang aman, berdasarkan perilaku tokennya:

### 0. Siapkan paket connector baru SEBELUM web (out-of-band)

Bundle yang disajikan `/api/connector/bundle` berasal dari web yang sedang
jalan, jadi sebelum web baru terdeploy bundle itu masih versi lama —
"connector baru dulu" tidak bisa diambil dari server lama. Paket dibuat
dari checkout repo pada commit PR yang akan dideploy, di mesin operator:

```bash
git checkout <commit-pr>          # checkout utuh, bukan subset
# Naikkan connector/VERSION (integer monotonik) pada SETIAP perubahan
# connector sebelum membuat arsip: self-update hanya mengambil bundle
# yang rilisnya LEBIH BARU dari connector terpasang, jadi bundle tanpa
# kenaikan VERSION tidak akan pernah terpasang otomatis.
cat connector/VERSION             # catat rilis ini, mis. 2026121601
# Arsip manual dibuat SETARA bundle server: bundle melewatkan dotfile,
# node_modules, *.log, *.tgz, *.bak, dan file > 5 MB — arsip polos
# `tar -C connector .` TIDAK persis sama dan bisa membawa file basi.
tar -czf asiko-connector-<commit>.tgz -C connector \
  --exclude='.*' --exclude='node_modules' --exclude='*.log' \
  --exclude='*.tgz' --exclude='*.bak' \
  $(cd connector && find . -type f -size -5M \
      ! -path './.*' ! -path './node_modules/*' \
      ! -name '*.log' ! -name '*.tgz' ! -name '*.bak' | sort)
sha256sum asiko-connector-<commit>.tgz   # catat hash ini
tar -tzf asiko-connector-<commit>.tgz | sort   # periksa isi: VERSION ada, tanpa dotfile/node_modules
```

Arsip itu (isi folder `connector/` setara bundle server) dibawa
ke tiap mesin connector lewat jalur operator yang sudah ada (scp/SSH
untuk VPS, salin file untuk PC Windows) dan hash-nya dicocokkan
(`sha256sum` di Linux, `Get-FileHash` di PowerShell) sebelum dipasang.
Jangan mengambil paket dari server lama dan jangan memasang arsip yang
hash-nya tidak cocok.

Pasang manual per mesin (connector berhenti dulu, data di folder data
connector tidak disentuh — profil Chrome, `worker.json`, dan pending
deliveries tetap):

- **Linux/VPS (systemd):** salin arsip ke VPS, lalu
  `sudo systemctl stop asiko-connector`, backup folder app lama
  (`cp -a ~/.asiko/app ~/.asiko/app.bak-<tanggal>`), lalu ekstrak ke
  folder app yang BERSIH — jangan ekstrak di atas folder lama, file basi
  dari versi lama akan tertinggal dan ikut ter-hash:
  `rm -rf ~/.asiko/app && mkdir -p ~/.asiko/app && tar -xzf asiko-connector-<commit>.tgz -C ~/.asiko/app`.
  **Selama jeda connector-dulu (web baru belum jalan dan belum
  terverifikasi), set `ASKO_AUTO_UPDATE=0`** pada unit/environment
  connector (mis. `sudo systemctl set-environment ASKO_AUTO_UPDATE=0`
  atau `Environment=ASKO_AUTO_UPDATE=0` di unit, lalu
  `sudo systemctl daemon-reload`), baru `sudo systemctl start asiko-connector`.
  Tanpa itu, maintenance 30-menitan bisa mengunduh bundle lama dari
  server lama dan menimpa connector manual yang lebih baru; connector
  memang menolak bundle yang rilisnya tidak lebih baru (anti-downgrade),
  tetapi `ASKO_AUTO_UPDATE=0` selama jeda adalah pengaman wajibnya.
  Sesudah web baru jalan DAN terverifikasi (langkah 2), kembalikan
  `ASKO_AUTO_UPDATE` seperti semula (hapus `0`-nya) dan restart service
  agar self-update normal lagi. Self-update otomatis hanya ada di jalur
  ini (Linux + systemd).
- **Windows (manual, tidak ada self-update):** salin arsip ke PC, periksa
  hash dengan `Get-FileHash`, hentikan connector (tutup proses node
  connector / tunggu tidak sedang merender lewat `http://127.0.0.1:8787/worker`),
  backup `%LOCALAPPDATA%\AsKO\app`, kosongkan folder app dulu
  (`Remove-Item -Recurse -Force %LOCALAPPDATA%\AsKO\app; New-Item -ItemType Directory %LOCALAPPDATA%\AsKO\app`)
  agar file basi versi lama tidak tertinggal, lalu ekstrak dengan tar
  bawaan Windows
  (`tar -xzf asiko-connector-<commit>.tgz -C %LOCALAPPDATA%\AsKO\app`),
  lalu nyalakan lagi lewat shortcut Startup / `tools\start-connector.ps1`
  di folder app. Installer `.cmd` dari dashboard baru berguna sesudah
  web baru jalan (ia mengunduh bundle dari server); untuk deploy pertama
  ini pakai arsip manual di atas.

Verifikasi tiap mesin sebelum lanjut ke web — persis, bukan kira-kira:

```bash
# Linux/VPS:
curl -s http://127.0.0.1:8787/health
cat ~/.asiko/app/VERSION
# Windows (PowerShell):
Invoke-RestMethod http://127.0.0.1:8787/health
Get-Content $env:LOCALAPPDATA\AsKO\app\VERSION
```

`/health` menjawab dengan `machine`, `version` (hash bundle folder app),
dan `release` (isi `VERSION`); `release` harus sama dengan rilis arsip
yang dicatat di langkah 0, laporan status mesin di dashboard segar
dengan `version`/`release` yang sama, dan tidak ada render yang sedang
berjalan. Mesin yang belum terverifikasi baru = jangan deploy web dulu.
Selama jeda ini render berhenti (lihat langkah 1) dan posting/gambar
karakter tetap jalan lewat bentuk legacy; jadwalkan jeda di luar jam
produksi dan jangan memperpanjangnya tanpa alasan.

### 1. Connector baru dulu, di semua mesin, baru web

- Connector baru ke server lama: claim render dari server lama tidak
  membawa `leaseToken`, jadi connector menolak render dan backoff
  (`claim_server_too_old`) — render berhenti sementara, **nol kredit
  terpakai**. Ini downtime render yang memang terjadi selama jeda;
  jadwalkan jeda di luar jam produksi.
- Posting TikTok dan gambar karakter tetap jalan selama jeda: claim
  bentuk baru yang ditolak skema strict server lama (`400
  invalid_action`) langsung dicoba ulang connector dalam bentuk legacy
  (`claim_post`/`claim_character` tanpa field baru) tanpa backoff, dan
  finish tanpa lease token diterima server lama. Bentuk legacy tidak
  membawa capability, jadi sesudah web baru jalan dengan flag slot
  menyala bentuk itu tetap tidak diberi pekerjaan — fallback ini tidak
  bisa melewati kendali slot.
- Verifikasi tiap mesin seperti di langkah 0 sebelum lanjut.

### 2. Baru deploy web

Setelah web baru jalan dan terverifikasi, render jalan lagi dengan
lease token; kembalikan `ASKO_AUTO_UPDATE` seperti semula di tiap mesin
Linux (hapus `0` dari jeda connector-dulu) dan restart service-nya,
lalu periksa `/health` + laporan dashboard sekali lagi.
`ASIKO_ACCOUNT_SLOTS` tetap tidak diset/`off` eksplisit sampai keputusan
menyalakan flag diambil terpisah. Flag `off` bukan berarti slot yang
pernah dibuat berhenti mengendalikan target TikTok: keputusan slot yang
sudah ada tetap berlaku fail-closed (posting berhenti beralasan, tidak
dialihkan ke akun lama), dan halaman Akun Terhubung tetap menyediakan
jalur darurat cabut/nonaktifkan/pilih-kembali-akun-lama secara eksplisit
selama flag mati. Workspace yang belum pernah membuat slot berjalan
legacy seperti sebelumnya.

### 3. Pantau jam pertama

Claim backoff, posting masuk review, jendela yang ditutup penjaga sumber
daya, dan laporan sanitasi.

**Jangan web dulu.** Connector lama ke server baru: heartbeat/wait/fail/
deliver/finish tanpa token ditolak fail-closed. Render lama yang
mengabaikan hasil heartbeat bisa terlanjur merender lalu deliver-nya
ditolak 409 (kredit terpakai, video tidak terposting), dan posting lama
bisa sudah tayang lalu finish-nya ditolak sehingga masuk review dengan
risiko posting ulang manual.

Backup database sebelum deploy web, dan uji migrasi pada salinan
database lama (termasuk job queued/running/waiting) di staging.
Rollback yang aman adalah **flag tetap `off` di server baru** (jalur
darurat cabut slot tetap terbuka di UI/API). Downgrade server ke versi
lama hanya setelah job `waiting` nol terverifikasi dan metadata
slot/tombstone di-strip atau database di-restore dari backup —
downgrade begitu saja bisa membuang slot/tombstone pada simpan berikutnya
dan meninggalkan job waiting yatim.

Nama mesin (`ASKO_MACHINE_NAME`/hostname) harus berbentuk nama host:
label pendek huruf/angka/strip/titik/garis bawah, spasi antar kata
(mis. `VM-18-187-ubuntu`, `PC Toko`). Nama di luar bentuk itu (termasuk
token panjang, utuh atau terpotong spasi) ditolak server sebagai pemilik
lease/laporan.

## Penjaga sumber daya: jendela ditutup dan dibuka lagi

Saat mesin ditahan (held) karena RAM/swap, jendela Chrome idle di atas
`ASKO_MAX_ACTIVE_WINDOWS` ditutup untuk meringankan mesin (jendela dengan
login TikTok dan akun terbanyak dipertahankan) dan ditandai
`guardClosed` di `profiles.json`. Begitu hold lepas, jendela itu dibuka
lagi otomatis satu per satu (jeda antar pembukaan, coba lagi setelah
cooldown bila gagal), termasuk setelah connector restart selama hold.
Self-update tetap bisa jalan saat held dengan cooldown 6 jam — kecuali
hold karena disk penuh — supaya mesin yang ditahan bug penjaga tetap
bisa menerima perbaikannya. `ASKO_MAX_ACTIVE_WINDOWS=0` (atau
`false`/`off`/`no`) berarti batas jendela aktif **nonaktif**, bukan nol
jendela. `ASKO_RESOURCE_GUARD=0` mematikan penahanan seluruhnya (laporan
tetap dikirim).

## Keputusan risiko: secret di laporan connector (audit keempat PR #59)

Asiko tidak meminta cookie/sesi dan tidak menyimpannya sebagai field.
Laporan/billing connector hanya diterima lewat daftar field: kode dari
daftar yang dikenal, `refresh` templat jam/tanggal, label maintenance dan
alasan penjaga sumber daya dibangun ulang dari kode/templat kanonis di
server (teks kiriman tidak disimpan), dan teks bebas yang memang perlu
(catatan maintenance, nama tampilan TikTok, nama slot) disaring scrubber
sebelum disimpan — termasuk secret terpotong chunk 4 karakter
(`abc1 def2 …`, `abc1-def2-…`) dan chunk huruf-saja sama panjang
(`abcde fghij …`). Identifier dibatasi bentuknya: email akun lokal pendek
maksimal satu chunk berdigit, username TikTok opaque (digit terselip
huruf / run sangat panjang) ditolak atau diganti di URL publish, dan URL
proyek Flow hanya UUID berversi.

**Risiko residual yang diterima secara eksplisit:** pemegang token
connector (bukan user biasa) yang jahat masih bisa meng-encode teks ke
field yang sah bentuknya — frasa kata biasa berakhir vokal, email/username
pendek yang tampak wajar, UUID berversi yang dibuat khusus, atau angka
billing. Scrubber pola pada dasarnya tidak bisa menutup encoding
steganografis di identifier/teks sah tanpa merusak label/email asli.
Karena itu klaim UI diturunkan apa adanya (tidak ada janji "tidak
menyimpan cookie/sesi" mutlak end-to-end) dan **token connector dijaga
seperti kata sandi**: siapa memegang token bisa melapor sebagai connector.
Bila token bocor, cabut/ganti tokennya; jangan mengandalkan scrubber.

Catatan nama mesin: nama yang berubah oleh sanitasi (mis. `PC O'Brien`,
`Café-PC`) kini memakai suffix hash nama mentahnya agar tidak bertabrakan
dengan mesin lain yang sanitasinya sama. Slot yang terikat ke nama lama
tanpa suffix perlu diikat ulang sekali sesudah connector diperbarui.

## Prioritas mesin connector (opsional)

Server web dapat mengutamakan satu mesin connector untuk claim render dan
posting TikTok lewat env:

```text
ASIKO_CONNECTOR_MACHINE_PRIORITY=DESKTOP-TU2JAL8,VM-18-187-ubuntu
```

Urutan daftar adalah urutan prioritas. Mesin berprioritas lebih rendah hanya
menunggu (`higher_priority_machine_available`) selama mesin yang lebih
diutamakan melapor segar (≤90 detik), tidak sibuk/dikendalikan manual, tidak
ditahan penjaga sumber daya, dan benar-benar siap untuk pekerjaan itu:
render memerlukan renderer + akun Flow terdeteksi (dan, saat flag slot
menyala, affinity akun/mesin/jendela yang sama), posting memerlukan username
TikTok yang sama. Bila mesin utama mati, stale, sibuk, atau tidak siap,
mesin berikutnya mengambil pekerjaan seperti biasa. Env tidak diset berarti
perilaku lama (siapa claim duluan). Prioritas tidak memindahkan job yang
sudah ter-claim; lease tetap berlaku.
