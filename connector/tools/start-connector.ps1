# Starts the AsKO connector under a supervisor (unless already running) and
# opens the Flow Chrome window of every profile. Run at Windows sign-in
# from a shortcut in the Startup folder. Windows PowerShell 5.1.
#
# Supervisor mode (2026-12-20): this script re-launches itself hidden as a
# supervisor that runs Node in a loop and restarts it after a self-update
# (exit code 75) or a crash (bounded backoff). The connector only enables
# Windows auto-update when ASKO_WINDOWS_SUPERVISED=1 is set by this
# supervisor, so an unsupervised connector never exits into nothing.
# Updates only replace connector files from the server bundle (version/hash
# checked, never a downgrade); Chrome profiles, worker.json, cookies and
# sessions are never touched or stored by the supervisor.
param([switch]$Supervise)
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

if ($Supervise) {
  $node = (Get-Command node -ErrorAction SilentlyContinue).Source
  if (-not $node) { Write-Log 'GAGAL supervisor: Node.js tidak ditemukan di PATH.'; exit 1 }
  $env:ASKO_WINDOWS_SUPERVISED = '1'
  $mutex = New-Object System.Threading.Mutex($false, 'Global\AsKOConnectorSupervisor')
  if (-not $mutex.WaitOne(0)) { Write-Log 'Supervisor lain sudah berjalan; keluar.'; exit 0 }
  $crashes = 0
  # Self-supervise hand-over: the unsupervised connector that spawned us
  # exits right after; wait for its port to free before starting Node.
  for ($i = 0; $i -lt 30 -and (Test-Connector); $i++) { Start-Sleep -Seconds 1 }
  while ($true) {
    Write-Log "Supervisor menjalankan connector dari $connector."
    $proc = Start-Process -FilePath $node -ArgumentList 'connector.mjs' -WorkingDirectory $connector -WindowStyle Hidden -PassThru `
      -RedirectStandardOutput (Join-Path $data 'connector.out.log') -RedirectStandardError (Join-Path $data 'connector.err.log')
    $startedAt = Get-Date
    $null = $proc.Handle
    $proc.WaitForExit()
    $code = $proc.ExitCode
    if (((Get-Date) - $startedAt).TotalMinutes -gt 10) { $crashes = 0 }
    if ($code -eq 75) {
      Write-Log 'Connector keluar untuk pembaruan (75); supervisor memulai ulang versi baru.'
      $crashes = 0
      Start-Sleep -Seconds 2
      continue
    }
    if ($code -eq 0) { Write-Log 'Connector berhenti normal (0); supervisor selesai.'; exit 0 }
    $crashes++
    if ($crashes -ge 10) {
      Write-Log 'GAGAL supervisor: connector crash 10 kali berurutan; berhenti agar tidak loop selamanya. Lihat connector.err.log.'
      exit 1
    }
    $wait = [Math]::Min(300, 10 * [Math]::Pow(2, [Math]::Min(5, $crashes - 1)))
    Write-Log "Connector crash (kode $code, ke-$crashes); supervisor memulai ulang dalam $wait detik."
    Start-Sleep -Seconds $wait
  }
}

if (Test-Connector) {
  Write-Log 'Connector sudah berjalan.'
} else {
  Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -ArgumentList @(
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"", '-Supervise')
  Write-Log 'Supervisor connector dinyalakan (auto-update Windows aktif).'
  for ($i = 0; $i -lt 60 -and -not (Test-Connector); $i++) { Start-Sleep -Seconds 1 }
  if (-not (Test-Connector)) { Write-Log 'GAGAL: connector tidak menjawab dalam 60 detik. Lihat connector.err.log.'; exit 1 }
}

$profiles = Invoke-RestMethod "$base/profiles"
foreach ($item in $profiles) {
  if (-not $item.id) { continue }
  try {
    Invoke-RestMethod -Method Post "$base/profiles/$([uri]::EscapeDataString($item.id))/open" | Out-Null
    Write-Log "Chrome profil $($item.id) dibuka."
  } catch { Write-Log "Profil $($item.id) gagal dibuka: $($_.Exception.Message)" }
}
Write-Log 'Selesai.'
