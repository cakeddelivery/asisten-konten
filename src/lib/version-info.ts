// "Versi & pembaruan" for the owner (2026-12-19): Cak asked where he can
// check the newest connector version himself, without waiting for anyone.
// The data already existed (bundle release/brief/hash on the server, each
// machine's release/brief/update lane/report time) but was buried in a
// folded "Detail teknis versi" and one long small-print line per machine.
// This module turns it into plain rows the status panel and the connector
// screen both show up front, including WHY a machine has not risen yet.

export type ConnectorBundleInfo = {
  release?: number | null;
  hash?: string | null;
  briefVersion?: string | null;
};

export type WebVersionInfo = {
  /** Short git commit of the running web build, or null when unknown. */
  commit: string | null;
  /** Where the commit came from, so an unknown is never dressed as known. */
  commitSource: 'env' | 'git' | 'unknown';
  /** Newest connector release the server offers for auto-update. */
  connectorRelease: number | null;
  briefVersion: string | null;
  bundleHash: string | null;
};

export type MachineVersionInput = {
  machine: string;
  fresh?: boolean;
  reportedAt?: number;
  version?: string;
  release?: number;
  briefVersion?: string;
  busy?: boolean;
  update?: { state?: string; at?: string; fromRelease?: number; toRelease?: number; note?: string } | null;
};

export type MachineVersionRow = {
  machine: string;
  /** "VPS", "Desktop (PC Windows)", or the machine name itself. */
  label: string;
  release: number | null;
  briefVersion: string | null;
  hash: string | null;
  /** Latest release on the server this machine is compared against. */
  latestRelease: number | null;
  state: 'latest' | 'behind' | 'stale' | 'unknown';
  badge: string;
  /** Report time in owner words, e.g. "laporan 09.42 WIB (baru saja)". */
  reportedText: string;
  /** Why it has not risen yet (or that it already has). Never empty. */
  reason: string;
  /** PC Windows: supervisor auto-update exists; an old Desktop without it
   * needs the copied PowerShell command ONCE (bootstrap), then rises itself. */
  isDesktop: boolean;
  /** Report is fresh (not stale), so fallback claims may rely on it. */
  fresh: boolean;
  /** Show the "Salin perintah update connector PC" button for this row. */
  needsPcUpdate: boolean;
};

const isVps = (machine: string) => /^(VM-|vps)/i.test(machine) || /vps/i.test(machine);
const isDesktop = (machine: string) => /^DESKTOP-/i.test(machine) || /desktop/i.test(machine);

export function machineLabel(machine: string): string {
  if (isVps(machine)) return `VPS (${machine})`;
  if (isDesktop(machine)) return `Desktop / PC Windows (${machine})`;
  return machine;
}

export function reportedAtText(reportedAt?: number, now = Date.now()): string {
  if (typeof reportedAt !== 'number' || !Number.isFinite(reportedAt) || reportedAt <= 0)
    return 'waktu laporan tidak tercatat';
  const time = new Date(reportedAt).toLocaleTimeString('id-ID', {
    timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', hour12: false,
  }).replace(':', '.');
  const minutes = Math.max(0, Math.round((now - reportedAt) / 60_000));
  const age = minutes < 2 ? 'baru saja'
    : minutes < 90 ? `${minutes} menit lalu`
    : minutes < 48 * 60 ? `${Math.round(minutes / 60)} jam lalu`
    : `${Math.round(minutes / 1440)} hari lalu`;
  return `laporan terakhir ${time} WIB (${age})`;
}

/**
 * Why this machine is (not) on the newest connector release, in owner
 * words. The update lane state wins when the connector reports one; a
 * connector too old to have a lane still gets its real reason (VPS waits
 * for maintenance/scan, PC Windows only rises via the installer), and a
 * stale report is named stale instead of being read as current.
 */
export function machineVersionRow(
  item: MachineVersionInput,
  bundle: ConnectorBundleInfo | undefined,
  now = Date.now(),
): MachineVersionRow {
  const latest = typeof bundle?.release === 'number' && bundle.release > 0 ? bundle.release : null;
  const release = typeof item.release === 'number' && item.release > 0 ? item.release : null;
  const briefVersion = item.briefVersion ?? null;
  const stale = item.fresh === false;
  const update = item.update;
  const to = update?.toRelease ?? latest;
  let state: MachineVersionRow['state'];
  let reason: string;
  if (release === null) {
    state = 'unknown';
    reason = 'connector belum melapor versinya (connector lama atau belum pernah melapor); '
      + (isDesktop(item.machine)
        ? 'salin perintah update connector PC di bawah ini, tempel di PowerShell PC itu.'
        : 'tunggu laporan berikutnya, jangan restart berulang.');
  } else if (latest !== null && release >= latest) {
    state = stale ? 'stale' : 'latest';
    reason = stale
      ? `rilis ${release} sama dengan server, tetapi laporannya basi — versi sekarang di mesin belum terbukti.`
      : update?.state === 'off' && isDesktop(item.machine)
        ? `sudah versi terbaru (rilis ${release}), tetapi supervisor auto-update belum terpasang: salin perintah update connector PC sekali di bawah ini; sesudah itu PC naik sendiri.`
        : `sudah versi terbaru (rilis ${release}, sama dengan server).`;
  } else {
    state = stale ? 'stale' : 'behind';
    const target = to ? ` ke rilis ${to}` : '';
    switch (update?.state) {
      case 'checking':
        reason = `sedang memeriksa pembaruan connector${target}…`; break;
      case 'downloading':
        reason = `sedang mengunduh pembaruan connector${target}…`; break;
      case 'restarting':
        reason = `pembaruan connector${target} terpasang; dimulai ulang otomatis.`; break;
      case 'waiting_idle':
        reason = `pembaruan connector${target} menunggu pekerjaan (render/posting) selesai, lalu dimulai ulang otomatis.`; break;
      case 'failed':
        reason = `pembaruan connector gagal${update.note ? ': ' + update.note : ''}; dicoba lagi otomatis, jangan restart berulang.`; break;
      case 'diverged':
        reason = 'versi connector berbeda dari server pada rilis yang sama; perlu pemasangan ulang.'; break;
      case 'off':
        reason = isDesktop(item.machine)
          ? `PC Windows belum memakai supervisor auto-update: salin perintah update connector PC di bawah ini sekali untuk naik${target} dan memasang supervisor; sesudah itu PC naik sendiri. Produksi tidak bergantung PC ini (VPS fallback).`
          : 'pembaruan otomatis tidak aktif di mesin ini; pasang ulang connector untuk naik versi.'; break;
      case 'current':
        // Lane says current but the release lags the bundle: the lane last
        // checked before this deploy. Say so instead of claiming latest.
        reason = `cek pembaruan terakhir bilang versi terbaru, tetapi server kini menawarkan rilis ${latest}; `
          + (isDesktop(item.machine)
            ? 'PC Windows dengan supervisor mengambilnya pada cek pembaruan berikutnya; bila belum ada supervisor, salin perintah update connector PC sekali di bawah ini.'
            : 'VPS mengambilnya pada cek pembaruan berikutnya (tiap ±5 menit).');
        break;
      default:
        reason = isDesktop(item.machine)
          ? `PC Windows belum memakai supervisor auto-update: salin perintah update connector PC di bawah ini sekali untuk naik${target} dan memasang supervisor; sesudah itu PC naik sendiri. Produksi tidak bergantung PC ini (VPS fallback).`
          : `pembaruan otomatis VPS menunggu perawatan/scan selesai${target} (jangan restart berulang).`;
    }
    if (stale) reason += ' Laporan mesin ini basi, jadi keadaan sekarang belum terbukti.';
  }
  const badge = state === 'latest' ? 'Versi terbaru'
    : state === 'behind' ? 'Belum naik'
    : state === 'stale' ? 'Laporan basi'
    : 'Versi belum terbaca';
  return {
    machine: item.machine,
    label: machineLabel(item.machine),
    release,
    briefVersion,
    hash: item.version ?? null,
    latestRelease: latest,
    state,
    badge,
    reportedText: reportedAtText(item.reportedAt, now),
    reason,
    isDesktop: isDesktop(item.machine),
    fresh: item.fresh !== false,
    needsPcUpdate: isDesktop(item.machine) && (state !== 'latest' || update?.state === 'off'),
  };
}

/** Rows for every machine that is not retired (>7 days silent). */
export function machineVersionRows(
  machines: readonly MachineVersionInput[] | undefined,
  bundle: ConnectorBundleInfo | undefined,
  now = Date.now(),
): MachineVersionRow[] {
  return (machines ?? [])
    .filter(item => !(item.fresh === false && typeof item.reportedAt === 'number'
      && now - item.reportedAt > 7 * 86_400_000))
    .map(item => machineVersionRow(item, bundle, now));
}

export function webVersionText(web: WebVersionInfo | undefined): string {
  if (!web) return 'Versi web belum terbaca.';
  const commit = web.commit ? `commit ${web.commit}` : 'commit tidak tercatat di server';
  const release = web.connectorRelease ? `connector terbaru di server rilis ${web.connectorRelease}` : 'rilis connector server tidak tercatat';
  const brief = web.briefVersion ? `brief ${web.briefVersion}` : 'brief tidak tercatat';
  return `Web Asiko: ${commit} · ${release} · ${brief}${web.bundleHash ? ` · hash bundle ${web.bundleHash}` : ''}.`;
}

/**
 * PowerShell update command for a PC Windows connector (2026-12-19: Cak
 * asked where the copy-command button went). The command itself carries
 * NO secret: it reads the server address and connector key from
 * worker.json already on that PC, downloads the newest bundle from the
 * Asiko server with that key, refuses while busy or when the bundle is
 * older than the installed release (anti-downgrade), keeps the old app
 * as app.prev, leaves the data folder (Chrome profiles, worker.json)
 * untouched, points the Startup shortcut + asiko-connector: link at the
 * new app, restarts, and only claims success after /health answers with
 * the new release. Paste the whole block into PowerShell on that PC.
 */
export function windowsUpdateCommand(): string {
  return String.raw`$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$data = Join-Path $env:LOCALAPPDATA 'AsKO\connector'
$app = Join-Path $env:LOCALAPPDATA 'AsKO\app'
$w = (Get-Content -Raw -LiteralPath (Join-Path $data 'worker.json')) -replace "^$([char]0xFEFF)", '' | ConvertFrom-Json
if (-not $w.server) { throw 'worker.json di PC ini tidak berisi alamat server Asiko. Pasang ulang connector dari dashboard.' }
$secret = if ($w.askoPassword) { $w.askoPassword } elseif ($w.token -like 'asikoc_*') { $w.token } else { '' }
if (-not $secret) { throw 'Kunci connector tidak ditemukan di worker.json PC ini. Pasang ulang connector dari dashboard.' }
$auth = if ($secret -like 'asikoc_*') { 'Bearer ' + $secret } else { 'Basic ' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('owner:' + $secret)) }
$busy = $false
try { $busy = [bool](Invoke-RestMethod 'http://127.0.0.1:8787/worker' -TimeoutSec 3).busy } catch {}
if ($busy) { throw 'Connector sedang merender/memposting. Tunggu sampai selesai, lalu jalankan perintah ini lagi.' }
$tmp = Join-Path $env:TEMP 'asiko-connector-update.tgz'
Invoke-WebRequest -UseBasicParsing -Uri ($w.server.TrimEnd('/') + '/api/connector/bundle') -Headers @{ Authorization = $auth } -OutFile $tmp
$next = $app + '.next'; $prev = $app + '.prev'
if (Test-Path $next) { Remove-Item -Recurse -Force $next }
New-Item -ItemType Directory -Force $next | Out-Null
& (Join-Path $env:WINDIR 'System32\tar.exe') -xzf $tmp -C $next
if ($LASTEXITCODE -ne 0) { throw 'Paket connector tidak bisa dibuka (tar).' }
Remove-Item $tmp -ErrorAction SilentlyContinue
if (-not (Test-Path (Join-Path $next 'connector.mjs'))) { throw 'Paket connector tidak lengkap.' }
$new = [int](Get-Content -Raw -LiteralPath (Join-Path $next 'VERSION')).Trim()
$cur = 0
try { $cur = [int](Invoke-RestMethod 'http://127.0.0.1:8787/health' -TimeoutSec 3).release } catch {}
if ($cur -eq 0 -and (Test-Path (Join-Path $app 'VERSION'))) { $cur = [int](Get-Content -Raw -LiteralPath (Join-Path $app 'VERSION')).Trim() }
if ($new -lt $cur) { throw "Paket server rilis $new lebih lama dari terpasang $cur; update dibatalkan (anti-downgrade)." }
Write-Host "Memperbarui connector PC: rilis $cur -> $new ..."
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*connector.mjs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Start-Sleep -Seconds 2
if (Test-Path $prev) { Remove-Item -Recurse -Force $prev }
if (Test-Path $app) { Move-Item $app $prev }
try { Move-Item $next $app } catch { if (Test-Path $prev) { Move-Item $prev $app }; throw }
$ps = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
$start = Join-Path $app 'tools\start-connector.ps1'
$launch = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $start + '"'
$key = 'HKCU:\Software\Classes\asiko-connector'
New-Item -Path ($key + '\shell\open\command') -Force | Out-Null
Set-ItemProperty -Path $key -Name '(default)' -Value 'URL:Asiko Connector'
Set-ItemProperty -Path $key -Name 'URL Protocol' -Value ''
Set-ItemProperty -Path ($key + '\shell\open\command') -Name '(default)' -Value ('"' + $ps + '" ' + $launch)
$link = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path ([Environment]::GetFolderPath('Startup')) 'AsKO Connector.lnk'))
$link.TargetPath = $ps; $link.Arguments = $launch; $link.WorkingDirectory = $app; $link.Save()
& $ps -NoProfile -ExecutionPolicy Bypass -File $start
$ok = $false
for ($i = 0; $i -lt 30 -and -not $ok; $i++) { try { $h = Invoke-RestMethod 'http://127.0.0.1:8787/health' -TimeoutSec 2; $ok = ($h.release -eq $new) } catch { Start-Sleep -Seconds 1 } }
if (-not $ok) { throw "Connector belum menjawab rilis $new sesudah update (yang menjawab: $($h.release)). Versi lama tersimpan di folder app.prev; lihat connector.err.log di folder data AsKO.' }
Write-Host "Selesai: connector rilis $($h.release) menyala. Cek panel Versi & pembaruan di dashboard: Desktop harus badge Versi terbaru." -ForegroundColor Green`;
}

/**
 * Honest Desktop/VPS-fallback line (audit 2026-12-21: Desktop still on
 * 2026121910 read as if production waited on it). Fallback is only
 * claimed when a VPS row is fresh AND on the latest release; otherwise
 * the panel says fallback is unproven instead of dressing it up.
 */
export function desktopFallbackText(rows: readonly MachineVersionRow[]): string | null {
  const desktop = rows.find(row => row.isDesktop);
  if (!desktop || desktop.state === 'latest') return null;
  const vpsReady = rows.some(row => !row.isDesktop && row.fresh && row.state === 'latest');
  return vpsReady
    ? 'Produksi tetap jalan lewat VPS fallback (VPS segar, versi terbaru) — Desktop yang belum naik tidak menahan produksi. Desktop lama cukup bootstrap manual sekali (salin perintah update di bawah); sesudah supervisor terpasang, PC naik sendiri.'
    : 'Desktop belum naik dan VPS fallback belum terbukti segar/versi terbaru dari laporan terakhir — jangan anggap produksi aman di VPS sampai laporan VPS segar terlihat. Desktop lama cukup bootstrap manual sekali (salin perintah update di bawah); sesudah supervisor terpasang, PC naik sendiri.';
}
