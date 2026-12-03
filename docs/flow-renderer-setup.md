# Setup renderer Flow di komputer (Windows)

Panduan ini menyiapkan `renderer.json` lalu mencoba satu render Flow sungguhan, tanpa perlu server AsKO, draft terjadwal, atau TikTok. Semua perintah dijalankan di **PowerShell**.

## Yang dibutuhkan

- Windows dengan **Google Chrome** dan **Node.js 22+** (`node -v`).
- Repo AsKO versi terbaru (`git pull`).
- **Folder pilot Flow** (server MCP Flow) yang sudah terpasang: isinya `package.json`, `dist\index.js`, dan `node_modules\@modelcontextprotocol\sdk`. Pilot ini tidak ada di repo AsKO. Bila `dist\index.js` atau `node_modules` belum ada, jalankan `npm install` (dan build-nya, bila ada) di folder itu.
- Akun Google yang punya kredit Flow.

Cek folder pilot (ganti path-nya):

```powershell
$pilot = "C:\path\ke\flow-mcp"
Test-Path "$pilot\dist\index.js"; Test-Path "$pilot\node_modules\@modelcontextprotocol\sdk"
```

Keduanya harus `True`.

## 1. Jalankan connector dan login Flow

```powershell
cd C:\path\ke\asisten-konten\connector
npm start
```

Buka http://127.0.0.1:8787. Tambahkan profil (mis. `sesi-a`) bila belum ada, klik **Buka Flow**, login Google di jendela Chrome yang muncul, lalu **buka sebuah proyek Flow**. Tunggu sampai status profil `READY` dan kredit terbaca. Jangan minimize jendela Chrome itu: Flow berhenti merespons bila tab tersembunyi.

## 2. Buat `renderer.json`

Di PowerShell **lain** (connector biarkan jalan), ganti dua path di bawah lalu jalankan. `ConvertTo-Json` menulis backslash dengan benar, dan `WriteAllText` menyimpan tanpa BOM (`Set-Content -Encoding utf8` di PowerShell 5 menambahkan BOM; connector versi terbaru tetap bisa membacanya, versi lama tidak).

```powershell
$dir = "$env:LOCALAPPDATA\AsKO\connector"
New-Item -ItemType Directory -Force $dir | Out-Null
$json = @{ pilot = "C:\path\ke\flow-mcp"; output = "$env:USERPROFILE\flow-mcp-out"; character = "" } | ConvertTo-Json
[IO.File]::WriteAllText("$dir\renderer.json", $json)
Get-Content "$dir\renderer.json"
```

- `pilot`: folder pilot Flow dari langkah di atas.
- `output`: folder tempat Flow menyimpan klip (dibuat otomatis).
- `character`: kosongkan, kecuali ingin menyebut nama karakter Flow tertentu.

## 3. Restart connector dan cek

Hentikan connector (Ctrl+C) lalu `npm start` lagi, karena `renderer.json` hanya dibaca saat mulai. Lalu:

```powershell
Invoke-RestMethod http://127.0.0.1:8787/worker
```

`renderer` harus `True`.

## 4. Cek gratis (tidak memakai kredit)

**Hentikan connector dulu (Ctrl+C).** Jendela Chrome-nya tetap terbuka. Connector memeriksa saldo dengan membuka panel akun di tab Flow yang sama, dan itu bisa mengganggu render.

```powershell
cd C:\path\ke\asisten-konten\connector
node tools/render-once.mjs
```

Hasil yang diharapkan:

```
Profil sesi-a (CDP 9400) · 10 dtk 360p · 1 klip · perkiraan 10 kredit
Flow: login=true proyek=true kredit=...
Siap. Jalankan lagi dengan --yes untuk render sungguhan (memakai kredit).
```

Profil tertentu: `--profile sesi-b`. Brief sendiri: `--brief brief.json` (kolom `title`, `persona`, `goal`, `audience`, `tone`, `restrictions`, `cta`, `voice`).

## 5. Render sungguhan (memakai kredit)

Default-nya video terpendek dan termurah: 10 detik, 360p, 1 klip, sekitar 10 kredit.

```powershell
node tools/render-once.mjs --yes
```

Render bisa makan beberapa menit. Bila berhasil, skrip mencetak path klip `.mp4` di folder `output`, kredit yang ditagih Flow, serta saldo sebelum dan sesudah. Putar klipnya untuk memastikan hasilnya benar. Untuk 720p tambahkan `--resolution 720p` (sekitar 3x kredit).

## Bila gagal

| Pesan | Artinya / perbaikan |
|---|---|
| `renderer.json belum ada atau tanpa "pilot"` | Ulangi langkah 2 |
| `bukan folder pilot Flow: @modelcontextprotocol/sdk tidak ditemukan` | Path `pilot` salah, atau `npm install` belum dijalankan di folder pilot |
| `belum ada profil dengan cdpPort` | Buka profil sekali lewat connector (langkah 1) |
| `Flow belum siap` / `flow_not_ready` | Login dan buka sebuah proyek di jendela Chrome profil itu |
| `kredit kurang` / `insufficient_credits` | Pakai profil lain (`--profile`) atau tunggu kredit terisi ulang |
| `flow_policy_refused` | Flow menolak prompt walau sudah diulang dengan kata lebih netral; ubah brief |
| `flow_render_timeout` | Render belum selesai dalam batas tunggu; cek jendela Flow, pastikan tidak di-minimize |
| Pilot gagal karena port `8787` terpakai | Pilot dan connector mungkin memakai port yang sama. Untuk uji ini connector harus dihentikan; untuk mode worker, jalankan connector di port lain: `$env:ASKO_CONNECTOR_PORT=8790; npm start` |

Kredit yang sudah terpakai sebelum gagal tetap dicetak (`Kredit yang sudah terpakai: ...`).

## Sesudah berhasil: mode worker

Mode worker adalah alur penuh: draft terjadwal di AsKO → server mengantrekan job render → connector merender di Flow → klip dikirim ke server dan dirakit → server memposting ke TikTok (privat, `SELF_ONLY`) pada jam jadwal.

**Urutan langkah ini penting.** Server mengantrekan render untuk setiap draft terjadwal yang profil produksinya aktif, tanpa memeriksa TikTok lebih dulu. Bila Direct Post belum siap, Flow tetap merender dan menagih kredit, lalu pengiriman gagal (`creator_unavailable`). Jadi pastikan langkah 1–3 beres sebelum mengaktifkan profil produksi.

### 1. Server AsKO dalam mode privat dengan Direct Post

Di `.env.local` (folder repo) harus ada:

| Variabel | Isi |
|---|---|
| `ASKO_PRIVATE_ORIGIN` | Origin HTTPS situs, mis. `https://asistenkonten.my.id` |
| `ASKO_PRIVATE_PASSWORD` | Kata sandi pemilik, minimal 32 karakter |
| `ASKO_STORAGE_KEY` | 64 karakter hex |
| `ASKO_DB_PATH` | Path absolut database SQLite |
| `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`, `TIKTOK_REDIRECT_URI` | Kredensial TikTok |
| `TIKTOK_DIRECT_POST` | `true` (meminta izin `video.publish`) |
| `TIKTOK_SCHEDULE_WORKER` | `true` (pekerja yang memposting pada jam jadwal) |

Restart server sesudah mengubah `.env.local`.

### 2. Sambungkan ulang TikTok dengan izin posting

Izin `video.publish` hanya diminta bila `TIKTOK_DIRECT_POST=true` saat menyambungkan. Buka **Pengaturan → Integrasi**, pilih **Sambungkan ulang atau ganti akun**, dan setujui semua izin. Di TikTok for Developers, **Content Posting API** dengan Direct Post dan scope `video.publish` harus aktif, dan akun harus ada di daftar Target users Sandbox (lihat [penyiapan provider](provider-setup.md)).

### 3. Isi `worker.json`

Perintah ini membaca kata sandi langsung dari `.env.local`, jadi kata sandi tidak perlu diketik atau ditempel ke mana pun. Bila server AsKO berjalan di komputer yang sama, `http://127.0.0.1:3000` cukup; bila tidak, pakai URL server.

```powershell
$pw = (Select-String -Path D:\ASKO_POST\.env.local -Pattern '^ASKO_PRIVATE_PASSWORD=(.*)$').Matches[0].Groups[1].Value.Trim('"')
$json = @{ server = "http://127.0.0.1:3000"; askoPassword = $pw } | ConvertTo-Json
[IO.File]::WriteAllText("$env:LOCALAPPDATA\AsKO\connector\worker.json", $json)
```

Jangan commit atau bagikan `worker.json`.

### 4. Siapkan satu draft uji

Di dashboard AsKO:

1. Aktifkan profil produksi untuk akun TikTok tadi dengan durasi **10** dan resolusi **360p** (paling murah, ~10 kredit).
2. Buat satu briefing, pastikan **caption terisi**, lalu jadwalkan **sekitar 30 menit dari sekarang**. Render butuh beberapa menit, dan video diposting pada jam jadwal itu. Jadwal yang sudah lewat dipindah otomatis ke slot rekomendasi berikutnya.

Server memeriksa antrean tiap 5 detik, jadi job dibuat segera sesudah draft tersimpan.

### 5. Jalankan connector dan pantau

```powershell
cd D:\ASKO_POST\connector
npm start
```

Worker mulai otomatis bila `worker.json` lengkap, dan mengerjakan **semua** draft terjadwal. Untuk uji yang hanya boleh memakai kredit satu video, nyalakan dengan batas; worker berhenti sendiri setelah 1 video terkirim:

```powershell
$env:ASKO_WORKER_LIMIT = "1"; npm start
```
 Di PowerShell lain:

```powershell
Invoke-RestMethod http://127.0.0.1:8787/worker
```

- `running: True`, `configured: True`, `renderer: True`: worker siap.
- `busy: True`: sedang merender. Jangan klik apa pun di jendela Flow.
- `handled` naik 1: klip terkirim dan video masuk antrean posting.
- `failed` naik dan `lastError` terisi: lihat tabel di bawah.

Pada jam jadwal, video muncul di akun TikTok sebagai **posting privat** (klien yang belum diaudit TikTok hanya boleh memposting privat).

| `lastError` | Artinya / perbaikan |
|---|---|
| `server_not_configured` | `worker.json` tidak terbaca; ulangi langkah 3 |
| `Unexpected end of JSON input` | Kata sandi salah atau server tidak dalam mode privat (langkah 1) |
| `no_profile` | Tidak ada akun Flow `READY` dengan kredit cukup di connector |
| `draft_not_scheduled` | Draft tidak punya jadwal; jadwalkan ulang |
| `creator_unavailable` | TikTok Direct Post belum siap (langkah 1–2). Kredit render sudah terpakai |
| `creator_options_changed` | TikTok tidak mengizinkan posting privat, atau video lebih panjang dari batas akun |
| `invalid_caption` | Caption kosong atau lebih dari 2.200 karakter |

## Pasang dari dashboard (tanpa PowerShell)

Cara termudah, terutama untuk PC baru: di dashboard klik tanda status PC di kanan atas → **Belum pernah memasang di PC ini?** → **Unduh pemasang**, lalu klik dua kali `Pasang-Asiko-Connector.cmd`. Bila Windows menampilkan "Windows melindungi PC Anda", klik **Info selengkapnya** → **Tetap jalankan**.

Pemasang itu:

- memeriksa Node.js 22+ (memasangnya dengan `winget` bila belum ada);
- mengunduh connector dari server Asiko ke `%LOCALAPPDATA%\AsKO\app` (tanpa git);
- menulis `worker.json` dengan **token connector** sendiri (dibuat saat pemasang diunduh; kata sandi pemilik tidak pernah ditulis ke PC). Hanya 5 token terbaru yang berlaku;
- mendaftarkan link `asiko-connector://`, sehingga tombol **Nyalakan connector** di dashboard bisa menyalakan connector dan membuka jendela Chrome Flow;
- memasang shortcut `AsKO Connector.lnk` di folder Startup, lalu menyalakan connector.

Data connector (`profiles.json`, `renderer.json`, profil Chrome) tetap di `%LOCALAPPDATA%\AsKO\connector` dan tidak diubah, kecuali `worker.json`. Menjalankan pemasang lagi memperbarui connector ke versi server; pemasang menolak berjalan saat connector sedang merender.

Status di dashboard: **PC offline** (connector tidak melapor 90 detik), **Flow belum siap** (connector menyala tapi worker/renderer belum diatur atau tidak ada akun Flow `READY`), **Merender video**, **PC siap**. Kartu "Akan tayang" menunjukkan keadaan tiap video: siap, sedang dirender, menunggu PC, gagal (dengan alasannya), atau belum diproduksi (mis. produksi otomatis akun itu mati).

## Pasang di VPS Linux (PC boleh mati)

Untuk VPS dengan desktop (Xvfb + VNC/noVNC) dan Google Chrome/Chromium yang sudah login Flow (dan TikTok):

1. Dashboard → tanda status PC → **Belum pernah memasang di PC ini?** → **Buat perintah pasang VPS** → **Salin perintah**.
2. Tempel di terminal VPS (SSH). Tambahkan profil Chrome yang sudah login, misalnya
   `--chrome-profile /home/ubuntu/.config/google-chrome`, dan sesuaikan `--display` dengan layar VNC (default `:99`).

Pemasang itu:

- memeriksa Node.js 22+ dan Chrome/Chromium;
- mengunduh connector dari server Asiko ke `~/.asiko/app`; data di `~/.asiko/connector` (token di `worker.json`, izin 600);
- mendaftarkan profil Chrome yang diberikan (`vps-1`, `vps-2`, …, port CDP mulai 9400); profil lama dipertahankan;
- memasang layanan systemd **asiko-connector** (menyala saat VPS menyala, restart otomatis, membuka semua profil Chrome di layar VNC);
- memasang **asiko-vnc-guard**: port 5900 dan 6080 hanya bisa dibuka dari VPS itu sendiri (buka dari luar lewat tunnel SSH);
- menolak berjalan saat connector sedang merender.

Perintah berguna: `sudo journalctl -u asiko-connector -f` (log), `sudo systemctl restart asiko-connector` (nyalakan ulang).

Catatan: jangan jalankan dua program yang memakai profil Chrome yang sama (misalnya driver lain dan connector). Chrome
hanya boleh dibuka satu proses per profil; tutup jendela Chrome profil itu sebelum layanan dinyalakan. Renderer Flow
(`renderer.json` dengan folder pilot) disiapkan terpisah.

## Menyalakan connector otomatis (cara manual)

`connector/tools/start-connector.ps1` menyalakan connector di latar belakang (bila belum berjalan) dan membuka jendela Chrome Flow setiap profil. Log ada di `%LOCALAPPDATA%\AsKO\connector\autostart.log`, `connector.out.log`, dan `connector.err.log`.

Pasang sekali, sebagai shortcut di folder Startup Windows (tanpa hak admin; berjalan setiap kali Anda login):

```powershell
$s = (New-Object -ComObject WScript.Shell).CreateShortcut("$([Environment]::GetFolderPath('Startup'))\AsKO Connector.lnk"); $s.TargetPath = "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe"; $s.Arguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "D:\ASKO_POST\connector\tools\start-connector.ps1"'; $s.WorkingDirectory = 'D:\ASKO_POST\connector'; $s.Save(); "Shortcut dibuat"
```

Ganti `D:\ASKO_POST` bila repo ada di folder lain.

- **Hentikan** connector yang berjalan di latar belakang: `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*connector.mjs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId }`
- **Nyalakan ulang** (mis. sesudah `git pull`): hentikan, lalu jalankan `powershell -NoProfile -ExecutionPolicy Bypass -File D:\ASKO_POST\connector\tools\start-connector.ps1`
- **Lepas** autostart: hapus `AsKO Connector.lnk` dari folder Startup (`shell:startup` di kotak Run, Win+R).

Agar render tidak terputus, atur Windows agar tidak tidur (Sleep) saat tercolok listrik: **Settings → System → Power & sleep → Sleep: Never**. Jendela Chrome Flow jangan di-minimize.
