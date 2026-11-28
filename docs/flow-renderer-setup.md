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

Di PowerShell **lain** (connector biarkan jalan), ganti dua path di bawah lalu jalankan. `ConvertTo-Json` menulis backslash dengan benar, jadi tidak perlu menulis JSON manual.

```powershell
$dir = "$env:LOCALAPPDATA\AsKO\connector"
New-Item -ItemType Directory -Force $dir | Out-Null
@{ pilot = "C:\path\ke\flow-mcp"; output = "$env:USERPROFILE\flow-mcp-out"; character = "" } |
  ConvertTo-Json | Set-Content -Encoding utf8 "$dir\renderer.json"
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

Untuk render otomatis dari server AsKO, isi `%LOCALAPPDATA%\AsKO\connector\worker.json` dengan `{"server":"https://asistenkonten.my.id","askoPassword":"..."}` (jangan di-commit), lalu jalankan connector. Worker mengambil job dari server tiap 15 detik. Job hanya dibuat untuk draft terjadwal, dan hanya bila TikTok Direct Post sudah tersambung; lihat [penyiapan provider](provider-setup.md).
