// The Windows installer the dashboard hands out: one .cmd file the person double-clicks once. It
// 1. checks Node.js (and installs it with winget when it is missing),
// 2. downloads the connector from this Asiko server into %LOCALAPPDATA%\AsKO\app,
// 3. signs the connector in with its own token (worker.json), so no password is typed or copied,
// 4. registers the asiko-connector: link, so the dashboard's "Nyalakan connector" button can start it,
// 5. starts the connector at every Windows sign-in (Startup folder), and starts it now.
// The connector's data (Flow profiles, renderer.json) stays in %LOCALAPPDATA%\AsKO\connector and is kept.
// The file is plain ASCII with CRLF line endings, which cmd.exe needs.
export const CONNECTOR_PROTOCOL = 'asiko-connector';

const MARK = '#ASIKO-PS#';

export function installerScript(server: string, token: string) {
  const origin = new URL(server).origin;
  if (!/^[A-Za-z0-9_-]{20,120}$/.test(token)) throw new Error('bad token');
  const cmd = [
    '@echo off',
    'title Pasang Asiko Connector',
    // PowerShell runs the part of this same file after the marker (the marker text is built so it appears only once).
    `powershell -NoProfile -ExecutionPolicy Bypass -Command "$f='%~f0'; iex ((Get-Content -Raw -LiteralPath $f) -split ('#'+'ASIKO-PS'+'#'))[1]"`,
    'if errorlevel 1 (echo. & echo Pemasangan belum selesai. Baca pesan di atas. & pause & exit /b 1)',
    'timeout /t 10',
    'exit /b 0',
    MARK,
  ];
  const ps = `
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$server = '${origin}'
$token = '${token}'
$data = Join-Path $env:LOCALAPPDATA 'AsKO\\connector'
$app = Join-Path $env:LOCALAPPDATA 'AsKO\\app'
$ps = Join-Path $env:WINDIR 'System32\\WindowsPowerShell\\v1.0\\powershell.exe'
function Step($text) { Write-Host ''; Write-Host ('== ' + $text) -ForegroundColor Cyan }
function NodeMajor { try { return [int]((& node -v) -replace '^v(\\d+).*', '$1') } catch { return 0 } }
try {
  Write-Host 'Asiko Connector: penghubung Asiko dengan Google Flow di PC ini.' -ForegroundColor Green
  Step 'Memeriksa Node.js'
  if ((NodeMajor) -lt 22) {
    if (Get-Command winget -ErrorAction SilentlyContinue) {
      Write-Host 'Memasang Node.js (beberapa menit, setujui bila Windows bertanya)...'
      winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements | Out-Host
      $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
    }
    if ((NodeMajor) -lt 22) {
      Write-Host 'Node.js versi 22 atau lebih baru belum terpasang. Halaman unduhannya dibuka sekarang: pasang versi LTS, lalu klik dua kali file ini lagi.' -ForegroundColor Yellow
      Start-Process 'https://nodejs.org/'
      exit 1
    }
  }
  Write-Host ('Node.js ' + (& node -v) + ' siap.')

  Step 'Mengunduh connector dari Asiko'
  $tmp = Join-Path $env:TEMP 'asiko-connector.tgz'
  Invoke-WebRequest -UseBasicParsing -Uri ($server + '/api/connector/bundle') -Headers @{ Authorization = ('Bearer ' + $token) } -OutFile $tmp

  Step 'Menghentikan connector lama'
  $busy = $false
  try { $busy = [bool](Invoke-RestMethod 'http://127.0.0.1:8787/worker' -TimeoutSec 3).busy } catch {}
  if ($busy) { Write-Host 'Connector sedang merender video. Tunggu sampai selesai, lalu klik dua kali file ini lagi.' -ForegroundColor Yellow; exit 1 }
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*connector.mjs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
  Start-Sleep -Seconds 2

  Step 'Memasang'
  New-Item -ItemType Directory -Force $data | Out-Null
  New-Item -ItemType Directory -Force $app | Out-Null
  & (Join-Path $env:WINDIR 'System32\\tar.exe') -xzf $tmp -C $app
  if ($LASTEXITCODE -ne 0) { throw 'File connector tidak bisa dibuka (tar).' }
  Remove-Item $tmp -ErrorAction SilentlyContinue
  $json = @{ server = $server; token = $token } | ConvertTo-Json
  [IO.File]::WriteAllText((Join-Path $data 'worker.json'), $json)
  $start = Join-Path $app 'tools\\start-connector.ps1'
  $launch = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $start + '"'

  Step 'Memasang tombol Nyalakan connector di dashboard'
  $key = 'HKCU:\\Software\\Classes\\${CONNECTOR_PROTOCOL}'
  New-Item -Path ($key + '\\shell\\open\\command') -Force | Out-Null
  Set-ItemProperty -Path $key -Name '(default)' -Value 'URL:Asiko Connector'
  Set-ItemProperty -Path $key -Name 'URL Protocol' -Value ''
  Set-ItemProperty -Path ($key + '\\shell\\open\\command') -Name '(default)' -Value ('"' + $ps + '" ' + $launch)

  Step 'Menyalakan otomatis setiap Windows menyala'
  $link = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path ([Environment]::GetFolderPath('Startup')) 'AsKO Connector.lnk'))
  $link.TargetPath = $ps; $link.Arguments = $launch; $link.WorkingDirectory = $app; $link.Save()

  Step 'Menyalakan connector'
  & $ps -NoProfile -ExecutionPolicy Bypass -File $start
  $ok = $false
  for ($i = 0; $i -lt 30 -and -not $ok; $i++) { try { Invoke-RestMethod 'http://127.0.0.1:8787/health' -TimeoutSec 2 | Out-Null; $ok = $true } catch { Start-Sleep -Seconds 1 } }
  if (-not $ok) { Write-Host ('Connector belum menjawab. Lihat ' + (Join-Path $data 'connector.err.log')) -ForegroundColor Yellow; exit 1 }
  Write-Host ''
  Write-Host 'Selesai. Connector menyala dan akan menyala sendiri setiap Windows login.' -ForegroundColor Green
  Write-Host 'Bila jendela Chrome Flow terbuka, login Google sekali di sana. Jangan di-minimize saat merender.'
  exit 0
} catch {
  Write-Host ('Gagal: ' + $_.Exception.Message) -ForegroundColor Red
  exit 1
}
`;
  return (cmd.join('\n') + ps).replace(/\r?\n/g, '\r\n');
}

// The Linux installer (a VPS with a desktop reached over VNC), fetched with one command:
//   curl -fsSL -H "Authorization: Bearer <token>" <origin>/api/connector/install-script | bash -s -- --display :99
// It installs the connector into ~/.asiko/app (data in ~/.asiko/connector), signs it in with the same token,
// registers existing Chrome profiles given with --chrome-profile (kept on re-runs), runs it as a systemd service that
// starts with the machine and opens those profiles on DISPLAY, and keeps the VNC ports (5900, 6080) closed to the
// internet at every boot. Re-running it updates the connector; it refuses while a video is rendering.
export function linuxInstallerScript(server: string, token: string) {
  const origin = new URL(server).origin;
  if (!/^[A-Za-z0-9_-]{20,120}$/.test(token)) throw new Error('bad token');
  return `#!/usr/bin/env bash
# Asiko Connector untuk Linux (VPS). Dibuat untuk ${origin}.
set -euo pipefail
SERVER='${origin}'
TOKEN='${token}'
DISPLAY_NUM=':99'
CHROME_ARGS=''
PROFILES=()
while [ $# -gt 0 ]; do
  case "$1" in
    --display) DISPLAY_NUM="$2"; shift 2 ;;
    --chrome-profile) PROFILES+=("$2"); shift 2 ;;
    --chrome-args) CHROME_ARGS="$2"; shift 2 ;;
    *) echo "Opsi tidak dikenal: $1"; exit 1 ;;
  esac
done
step() { printf '\\n== %s\\n' "$1"; }
APP="$HOME/.asiko/app"
DATA="$HOME/.asiko/connector"

step 'Memeriksa Node.js dan Chrome'
NODE="$(command -v node || true)"
[ -n "$NODE" ] || { echo 'Node.js belum terpasang (butuh versi 22 atau lebih baru).'; exit 1; }
MAJOR="$("$NODE" -p 'process.versions.node.split(".")[0]')"
[ "$MAJOR" -ge 22 ] || { echo "Node.js $("$NODE" -v) terlalu lama; butuh versi 22 atau lebih baru."; exit 1; }
CHROME="$(command -v google-chrome || command -v google-chrome-stable || command -v chromium-browser || command -v chromium || true)"
[ -n "$CHROME" ] || { echo 'Google Chrome / Chromium tidak ditemukan.'; exit 1; }
echo "Node $("$NODE" -v) · Chrome $CHROME · layar $DISPLAY_NUM"

step 'Memeriksa connector yang sedang berjalan'
if curl -fsS -m 3 http://127.0.0.1:8787/worker 2>/dev/null | grep -q '"busy":true'; then
  echo 'Connector sedang merender video. Tunggu sampai selesai, lalu jalankan perintah ini lagi.'; exit 1
fi

step 'Mengunduh connector dari Asiko'
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
curl -fsS -H "Authorization: Bearer $TOKEN" "$SERVER/api/connector/bundle" -o "$TMP/connector.tgz"
mkdir -p "$TMP/app" "$DATA"
tar -xzf "$TMP/connector.tgz" -C "$TMP/app"
[ -f "$TMP/app/connector.mjs" ] || { echo 'Paket connector tidak lengkap.'; exit 1; }

step 'Memasang'
sudo systemctl stop asiko-connector 2>/dev/null || true
rm -rf "$APP"
mkdir -p "$(dirname "$APP")"
mv "$TMP/app" "$APP"
umask 077
printf '{"server":"%s","token":"%s"}\\n' "$SERVER" "$TOKEN" > "$DATA/worker.json"
chmod 600 "$DATA/worker.json"
# Existing Chrome profiles (already signed in to Flow/TikTok) are added once; profiles already known are kept.
if [ \${#PROFILES[@]} -gt 0 ]; then
  ASKO_DATA="$DATA" "$NODE" -e '
    const fs = require("fs"), path = require("path");
    const file = path.join(process.env.ASKO_DATA, "profiles.json");
    let list = []; try { list = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
    for (const dir of process.argv.slice(1)) {
      const full = path.resolve(dir);
      if (!fs.existsSync(full)) { console.log("Lewati (tidak ada): " + full); continue; }
      if (list.some(p => p.profileDir === full)) { console.log("Sudah terdaftar: " + full); continue; }
      const n = list.length + 1, used = new Set(list.map(p => p.cdpPort));
      let port = 9400; while (used.has(port)) port++;
      list.push({ id: "vps-" + n, email: "vps-" + n + "@asiko.local", status: "DISCONNECTED", credits: null, plan: null, lastSeen: null, profileDir: full, cdpPort: port });
      console.log("Profil vps-" + n + ": " + full + " (port " + port + ")");
    }
    fs.writeFileSync(file, JSON.stringify(list, null, 1));
  ' "\${PROFILES[@]}"
fi

step 'Menjaga port VNC tertutup dari internet (setiap boot)'
sudo tee /usr/local/sbin/asiko-vnc-guard >/dev/null <<'GUARD'
#!/bin/sh
# Only this machine itself may reach VNC (5900) and noVNC (6080); open them from outside through an SSH tunnel.
for p in 5900 6080; do
  iptables -C INPUT -p tcp --dport "$p" ! -s 127.0.0.1 -j DROP 2>/dev/null || iptables -I INPUT -p tcp --dport "$p" ! -s 127.0.0.1 -j DROP
  ip6tables -C INPUT -p tcp --dport "$p" ! -s ::1 -j DROP 2>/dev/null || ip6tables -I INPUT -p tcp --dport "$p" ! -s ::1 -j DROP
done
GUARD
sudo chmod 755 /usr/local/sbin/asiko-vnc-guard
sudo tee /etc/systemd/system/asiko-vnc-guard.service >/dev/null <<UNIT
[Unit]
Description=Asiko: tutup port VNC dari internet
After=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/asiko-vnc-guard
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
UNIT

step 'Menyalakan otomatis setiap VPS menyala'
# Chrome needs a display: prefer Xvfb with a free server number (a fixed
# :99 orphaned by a dead Xvfb/X server made every Chrome start fail with
# "cannot open display"); fall back to the given DISPLAY (VNC desktop).
XVFB_RUN="$(command -v xvfb-run || true)"
if [ -n "$XVFB_RUN" ]; then
  EXEC_PREFIX="$XVFB_RUN --auto-servernum -s \"-screen 0 1400x1000x24\" "
  DISPLAY_ENV="# DISPLAY diatur xvfb-run (nomor bebas)"
else
  EXEC_PREFIX=""
  DISPLAY_ENV="$DISPLAY_ENV"
fi
sudo tee /etc/systemd/system/asiko-connector.service >/dev/null <<UNIT
[Unit]
Description=Asiko Connector (Google Flow + posting)
After=network-online.target asiko-vnc-guard.service
Wants=network-online.target

[Service]
User=$USER
WorkingDirectory=$APP
Environment=HOME=$HOME
Environment=DISPLAY=$DISPLAY_NUM
Environment=ASKO_CHROME_PATH=$CHROME
Environment=ASKO_OPEN_PROFILES_ON_START=1
Environment="ASKO_CHROME_ARGS=$CHROME_ARGS"
ExecStart=\${EXEC_PREFIX}$NODE $APP/connector.mjs
# Chrome is spawned detached by the connector and must survive a
# connector restart/self-update; the default control-group kill took
# every Chrome window down with the service ("sering mati").
KillMode=process
Restart=always
RestartSec=15

[Install]
WantedBy=multi-user.target
UNIT
sudo systemctl daemon-reload
sudo systemctl enable --now asiko-vnc-guard.service >/dev/null
sudo systemctl enable asiko-connector.service >/dev/null
sudo systemctl restart asiko-connector.service

step 'Memeriksa'
for i in $(seq 1 30); do curl -fsS -m 2 http://127.0.0.1:8787/health >/dev/null 2>&1 && break; sleep 1; done
if ! curl -fsS -m 2 http://127.0.0.1:8787/health >/dev/null 2>&1; then
  echo 'Connector belum menjawab. Lihat: sudo journalctl -u asiko-connector -n 50'; exit 1
fi
curl -fsS -m 3 http://127.0.0.1:8787/worker; echo
echo
echo 'Selesai. Connector berjalan sebagai layanan asiko-connector dan menyala sendiri setiap VPS menyala.'
echo 'Log: sudo journalctl -u asiko-connector -f   ·   Port VNC hanya bisa dibuka lewat tunnel SSH.'
`;
}
