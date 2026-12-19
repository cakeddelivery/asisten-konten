'use client';
import {
  machineVersionRows, webVersionText,
  type ConnectorBundleInfo, type MachineVersionInput, type WebVersionInfo,
} from '@/lib/version-info';

/**
 * "Versi & pembaruan": always visible (never folded into a details), so
 * the owner can check web HEAD, the newest connector release on the
 * server, and each machine's release/brief/report time/update reason
 * directly — panel status and Layar connector show the same rows.
 */
export function VersionInfoPanel({ webVersion, connectorBundle, machines, highlightMachine }: {
  webVersion?: WebVersionInfo;
  connectorBundle?: ConnectorBundleInfo;
  machines?: readonly MachineVersionInput[];
  highlightMachine?: string;
}) {
  const bundle: ConnectorBundleInfo = connectorBundle ?? (webVersion
    ? { release: webVersion.connectorRelease, hash: webVersion.bundleHash, briefVersion: webVersion.briefVersion }
    : {});
  const rows = machineVersionRows(machines, bundle);
  return <section className="version-info" aria-label="Versi dan pembaruan connector">
    <b>Versi &amp; pembaruan</b>
    <p className="version-info-web">{webVersionText(webVersion)}</p>
    {rows.length === 0
      ? <p className="version-info-empty">Belum ada mesin connector yang melapor, jadi versi VPS/Desktop belum bisa dicek di sini.</p>
      : rows.map(row => <div key={row.machine} className="version-info-row"
          data-state={row.state} data-highlight={row.machine === highlightMachine || undefined}>
          <p className="version-info-head">
            <span>{row.label}</span>
            <b data-state={row.state}>{row.badge}</b>
          </p>
          <p className="version-info-detail">
            Connector rilis {row.release ?? 'tidak tercatat'}
            {row.latestRelease ? ` dari terbaru ${row.latestRelease}` : ''}
            {' · brief '}{row.briefVersion ?? 'tidak tercatat'}
            {row.hash ? ` · hash ${row.hash}` : ''}
            {' · '}{row.reportedText}
          </p>
          <p className="version-info-reason">{row.reason}</p>
        </div>)}
  </section>;
}
