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
