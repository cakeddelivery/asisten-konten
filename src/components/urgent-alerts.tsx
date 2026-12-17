'use client';
import { useEffect, useState } from 'react';
import { AlertTriangle, ChevronDown, Siren, Wrench } from 'lucide-react';
import type { Blocker } from '@/lib/production-health';
import { ConnectorStart } from './pc-status';

// The red "Perlu tindakan segera" banner (with the maintenance agents' failures),
// the "Laporan agent perawatan" panel (what they repaired by themselves): everything that stops production right now (lib/production-health),
// worked out by the server with each /api/flow/status poll. Urgent items stay until their cause is fixed; items that
// only need a look ("warn") can be folded away. The tab title shows how many urgent items there are.
export function UrgentAlerts({ blockers, showWarnings, onStart }: { blockers?: Blocker[]; showWarnings: boolean; onStart?: () => void }) {
  const urgent = (blockers ?? []).filter(item => item.level === 'urgent');
  const warn = showWarnings ? (blockers ?? []).filter(item => item.level === 'warn' && !item.report) : [];
  // What the maintenance agents repaired or adapted to by themselves in the last day (their failures are urgent).
  const reports = showWarnings ? (blockers ?? []).filter(item => item.report) : [];
  const [open, setOpen] = useState(true);
  useEffect(() => {
    const base = document.title.replace(/^\(\d+\) /, '');
    document.title = urgent.length ? `(${urgent.length}) ${base}` : base;
    return () => { document.title = document.title.replace(/^\(\d+\) /, ''); };
  }, [urgent.length]);
  if (!urgent.length && !warn.length && !reports.length) return null;
  const link = (item: Blocker) => item.href.startsWith('asiko-connector:') ? <ConnectorStart onStart={onStart}/> : <a className={'btn btn-small ' + (item.level === 'urgent' ? 'btn-primary' : 'btn-outline')} href={item.href}
    onClick={item.href.startsWith('asiko-connector:') ? onStart : undefined}>{item.action}</a>;
  const groupLabel = (item: Blocker) => item.scope === 'shared' ? 'Mesin/server bersama' : `Profil ${item.profileName ?? 'bisnis'}${item.account ? ` (${item.account})` : ''}`;
  const grouped = (items: Blocker[]) => [...items.reduce((map, item) => map.set(groupLabel(item), [...(map.get(groupLabel(item)) ?? []), item]), new Map<string, Blocker[]>())];
  const summary = (items: Blocker[]) => grouped(items).map(([label, list]) => `${label}: ${list.length}`).join(' · ');
  return <>
    {urgent.length > 0 && <section className="urgent-alerts" role="alert" aria-live="assertive">
      <div className="urgent-head"><span className="urgent-icon"><Siren size={18}/></span><div><b>Perlu tindakan segera per profil</b><small>{urgent.length} hal · {summary(urgent)}</small></div></div>
      {grouped(urgent).map(([label, items]) => <div key={label}><h3>{label}</h3><ul>{items.map(item => <li key={item.key}><div><strong>{item.title}</strong><p>{item.body}</p></div>{link(item)}</li>)}</ul></div>)}
    </section>}
    {warn.length > 0 && <section className="warn-alerts" role="status">
      <button type="button" className="warn-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <AlertTriangle size={16}/><span>{warn.length} hal perlu dicek per profil</span><small>{summary(warn)}</small><ChevronDown size={16}/>
      </button>
      {open && grouped(warn).map(([label, items]) => <div key={label}><h3>{label}</h3><ul>{items.map(item => <li key={item.key}><div><strong>{item.title}</strong><p>{item.body}</p></div>{link(item)}</li>)}</ul></div>)}
    </section>}
    {reports.length > 0 && <details className="maintenance-report">
      <summary className="maintenance-head"><span className="maintenance-icon"><Wrench size={16}/></span><div><b>Laporan agent perawatan mesin bersama</b><small>Diperbaiki otomatis dalam 24 jam terakhir, tidak perlu tindakan</small></div><ChevronDown size={16}/></summary>
      <ul>{reports.map(item => <li key={item.key}><div><strong>{item.title}</strong><p>{item.body}</p></div></li>)}</ul>
    </details>}
  </>;
}
