# Starts the AsKO connector in the background (unless it is already running) and opens the Flow Chrome window of
# every profile, so renders can start without anyone clicking. Run at Windows sign-in from a shortcut in the
# Startup folder; see docs/flow-renderer-setup.md ("Menyalakan connector otomatis"). Windows PowerShell 5.1.
$ErrorActionPreference = 'Stop'
$connector = Split-Path -Parent $PSScriptRoot
$data = Join-Path $env:LOCALAPPDATA 'AsKO\connector'
New-Item -ItemType Directory -Force $data | Out-Null
$log = Join-Path $data 'autostart.log'
function Write-Log([string]$text) { Add-Content -Path $log -Value ('{0:yyyy-MM-dd HH:mm:ss} {1}' -f (Get-Date), $text) }

$port = 8787
if ($env:ASKO_CONNECTOR_PORT) { $port = [int]$env:ASKO_CONNECTOR_PORT }
$base = "http://127.0.0.1:$port"
function Test-Connector { try { Invoke-RestMethod "$base/health" -TimeoutSec 3 | Out-Null; return $true } catch { return $false } }

if (Test-Connector) {
  Write-Log 'Connector sudah berjalan.'
} else {
  $node = (Get-Command node -ErrorAction SilentlyContinue).Source
  if (-not $node) { Write-Log 'GAGAL: Node.js tidak ditemukan di PATH.'; exit 1 }
  # Output goes to files next to the connector's settings; each start replaces the previous run's files.
  Start-Process -FilePath $node -ArgumentList 'connector.mjs' -WorkingDirectory $connector -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $data 'connector.out.log') -RedirectStandardError (Join-Path $data 'connector.err.log')
  Write-Log "Connector dinyalakan dari $connector."
  for ($i = 0; $i -lt 60 -and -not (Test-Connector); $i++) { Start-Sleep -Seconds 1 }
  if (-not (Test-Connector)) { Write-Log 'GAGAL: connector tidak menjawab dalam 60 detik. Lihat connector.err.log.'; exit 1 }
}

# Open (or attach to, when it is already running) the Chrome window of every Flow profile.
$profiles = Invoke-RestMethod "$base/profiles"
foreach ($item in $profiles) {
  if (-not $item.id) { continue }
  try {
    Invoke-RestMethod -Method Post "$base/profiles/$([uri]::EscapeDataString($item.id))/open" | Out-Null
    Write-Log "Chrome profil $($item.id) dibuka."
  } catch { Write-Log "Profil $($item.id) gagal dibuka: $($_.Exception.Message)" }
}
Write-Log 'Selesai.'
