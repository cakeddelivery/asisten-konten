'use client';
import { useState } from 'react';
import {
  desktopFallbackText, machineVersionRows, webVersionText, windowsUpdateCommand,
  type ConnectorBundleInfo, type MachineVersionInput, type MachineVersionRow, type WebVersionInfo,
} from '@/lib/version-info';

/**
 * "Salin perintah update connector PC" (2026-12-19): the supervisor
 * auto-update lane exists, but an old Desktop (e.g. 2026121910) has not
 * got it yet, so its row carries the one-time bootstrap PowerShell
 * command to paste on that PC. The command contains no secret — it reads
 * the connector key from worker.json already on the PC — and the success
 * hint names exactly what must change in this same panel.
 */
function PcUpdateCommand({ row }: { row: MachineVersionRow }) {
  const [state, setState] = useState<'idle' | 'copied' | 'error'>('idle');
  const command = windowsUpdateCommand();
  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      setState('copied');
    } catch {
      setState('error');
    }
  }
  return <div className="version-info-update">
    <button type="button" className="btn btn-outline btn-small" onClick={() => void copy()}>
      {state === 'copied' ? 'Perintah tersalin' : 'Salin perintah update connector PC'}
    </button>
    {state === 'error' && <p className="version-info-reason">Clipboard ditolak browser: blok perintah di bawah ini lalu salin manual (Ctrl+C).</p>}
    <code className="version-info-command">{command}</code>
    <ol className="version-info-steps">
      <li>Di PC itu, buka <b>PowerShell</b>, tempel perintahnya, lalu Enter. Perintah ini tidak berisi kunci: kunci dibaca dari <code>worker.json</code> di PC itu sendiri, dan folder data (profil Chrome) tidak disentuh.</li>
      <li>Hint berhasil: PowerShell menulis <b>Selesai: connector rilis {row.latestRelease ?? 'terbaru'} menyala</b>, lalu di panel ini baris Desktop berubah badge <b>Versi terbaru</b>{row.latestRelease ? <> rilis {row.latestRelease}</> : null}. Bila connector sedang merender/memposting, perintah berhenti sendiri — jalankan lagi sesudah selesai.</li>
    </ol>
  </div>;
}

/**
 * "Versi & pembaruan": always visible (never folded into a details), so
 * the owner can check web HEAD, the newest connector release on the
 * server, and each machine's release/brief/report time/update reason
 * directly — panel status and Layar connector show the same rows.
 */
export function VersionInfoPanel({ webVersion, connectorBundle, machines, highlightMachine, azkaMode = false }: {
  webVersion?: WebVersionInfo;
  connectorBundle?: ConnectorBundleInfo;
  machines?: readonly MachineVersionInput[];
  highlightMachine?: string;
  // Mode azka: hanya connector posting TikTok yang segar; mesin render
  // lama/Desktop basi dan detail hash/brief tidak memenuhi layar.
  azkaMode?: boolean;
}) {
  const bundle: ConnectorBundleInfo = connectorBundle ?? (webVersion
    ? { release: webVersion.connectorRelease, hash: webVersion.bundleHash, briefVersion: webVersion.briefVersion }
    : {});
  const rows = machineVersionRows(azkaMode ? (machines ?? []).filter(machine => machine.fresh === true) : machines, bundle);
  return <section className="version-info" aria-label={azkaMode ? 'Versi dan pembaruan connector posting TikTok' : 'Versi dan pembaruan connector'}>
    <b>{azkaMode ? <>Versi &amp; pembaruan connector posting</> : <>Versi &amp; pembaruan</>}</b>
    <p className="version-info-web">{webVersionText(webVersion)}</p>
    {!azkaMode && desktopFallbackText(rows) && <p className="version-info-reason">{desktopFallbackText(rows)}</p>}
    {rows.length === 0
      ? <p className="version-info-empty">{azkaMode ? 'Connector posting TikTok belum melapor segar.' : 'Belum ada mesin connector yang melapor, jadi versi VPS/Desktop belum bisa dicek di sini.'}</p>
      : rows.map(row => <div key={row.machine} className="version-info-row"
          data-state={row.state} data-highlight={row.machine === highlightMachine || undefined}>
          <p className="version-info-head">
            <span>{row.label}</span>
            <b data-state={row.state}>{row.badge}</b>
          </p>
          <p className="version-info-detail">
            Connector posting rilis {row.release ?? 'tidak tercatat'}
            {row.latestRelease ? ` dari terbaru ${row.latestRelease}` : ''}
            {!azkaMode && <>{' · brief '}{row.briefVersion ?? 'tidak tercatat'}
            {row.hash ? ` · hash ${row.hash}` : ''}</>}
            {' · '}{row.reportedText}
          </p>
          <p className="version-info-reason">{row.reason}</p>
          {row.needsPcUpdate && <PcUpdateCommand row={row}/>}
        </div>)}
  </section>;
}
