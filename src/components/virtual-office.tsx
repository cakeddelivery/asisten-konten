'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Minus, Plus, RotateCcw, RotateCw } from 'lucide-react';
import { AgentAvatar } from './agent-avatar';
import { crewOf, handoffs, type Crew, type OfficeStatus } from '@/lib/virtual-office';
import type { OfficeHandle } from './office-scene';

const stateNames: Record<Crew['state'], string> = { working: 'Bekerja', idle: 'Siaga', attention: 'Perlu dicek', error: 'Terhambat', away: 'Connector mati' };

// The CCTV Office's Virtual Office: a 3D room (components/office-scene.ts) where the six AI team members work at the
// desks of their divisions, live from the production status, and under it the same team as a list (also the
// accessible view, and the only one without WebGL). Selecting someone, in the room or the list, shows their task,
// what they are doing now and what blocks them, with the fix.
export function VirtualOffice({ status }: { status?: OfficeStatus }) {
  const crew = useMemo(() => crewOf(status), [status]);
  const crewRef = useRef<Crew[]>(crew);
  const host = useRef<HTMLDivElement>(null);
  const handle = useRef<OfficeHandle | undefined>(undefined);
  const previous = useRef<OfficeStatus | undefined>(undefined);
  const [selected, setSelected] = useState<string | null>(null);
  const [mode, setMode] = useState<'loading' | '3d' | 'list'>('loading');

  useEffect(() => { crewRef.current = crew; }, [crew]);

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    let cancelled = false;
    const probe = document.createElement('canvas');
    if (!(probe.getContext('webgl2') ?? probe.getContext('webgl'))) { setMode('list'); return; }
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const touch = matchMedia('(hover: none), (pointer: coarse)').matches;
    import('./office-scene')
      .then(module => module.createOffice(element, crewRef, { select: id => setSelected(id), reduced, touch }))
      .then(office => { if (cancelled) office.dispose(); else { handle.current = office; setMode('3d'); } })
      .catch(() => { if (!cancelled) setMode('list'); });
    return () => { cancelled = true; handle.current?.dispose(); handle.current = undefined; };
  }, []);

  // Work that moved down the line since the last reading is carried to the next desk.
  useEffect(() => {
    for (const [from, to] of handoffs(previous.current, status)) handle.current?.handoff(from, to);
    if (status) previous.current = status;
  }, [status]);

  useEffect(() => { handle.current?.focus(selected); }, [selected]);

  const active = crew.find(item => item.id === selected);
  const working = crew.filter(item => item.state === 'working').length;
  const blocked = crew.filter(item => item.state === 'error').length;
  return <section className="work-card office-card" aria-labelledby="office-heading">
    <div className="section-title-row">
      <div><h2 id="office-heading">Virtual Office</h2><p>Gedung ASIKO: enam divisi di ruangannya masing-masing, dari ide sampai posting. Ketuk karyawan untuk melihat tugasnya.</p></div>
      <div className="btn-row">
        <span className="pill pill-ok">{working} bekerja</span>
        {blocked > 0 && <span className="pill pill-bad">{blocked} terhambat</span>}
      </div>
    </div>
    {mode !== 'list' && <div className="office-stage" data-mode={mode}>
      <div className="office-view" ref={host}/>
      {mode === 'loading' && <p className="office-loading" role="status">Menyiapkan gedung ASIKO…</p>}
      {mode === '3d' && <div className="office-tools" aria-label="Kamera kantor">
        <button type="button" className="icon-btn" aria-label="Putar ke kiri" onClick={() => handle.current?.turn(-1)}><RotateCcw size={17}/></button>
        <button type="button" className="icon-btn" aria-label="Putar ke kanan" onClick={() => handle.current?.turn(1)}><RotateCw size={17}/></button>
        <button type="button" className="icon-btn" aria-label="Perbesar" onClick={() => handle.current?.zoom(-1)}><Plus size={17}/></button>
        <button type="button" className="icon-btn" aria-label="Perkecil" onClick={() => handle.current?.zoom(1)}><Minus size={17}/></button>
      </div>}
    </div>}
    {mode === 'list' && <p className="compact-help" role="note">Tampilan 3D memerlukan WebGL. Status tim tetap tampil di bawah.</p>}
    {active && <div className="office-detail" data-state={active.state} role="status" aria-live="polite">
      <AgentAvatar name={active.name}/>
      <div>
        <strong>{active.name} · {active.division}</strong>
        <small>Tugas: {active.task}</small>
        <p><b>{stateNames[active.state]}</b> · {active.note}</p>
        {active.blockers.map(item => <p key={item.key} className="office-fix"><span>{item.title}</span><a className="btn btn-small btn-primary" href={item.href}>{item.action}</a></p>)}
      </div>
      <button type="button" className="text-link" onClick={() => setSelected(null)}>Tutup</button>
    </div>}
    <ul className="office-roster">{crew.map(item => <li key={item.id}>
      <button type="button" className="ai-worker" data-state={item.state} aria-pressed={selected === item.id} onClick={() => setSelected(selected === item.id ? null : item.id)}>
        <i style={{ background: item.color }} aria-hidden="true"/>
        <AgentAvatar name={item.name}/>
        <span><strong>{item.name} <small>{item.division}</small></strong><small>{item.bubble}</small></span>
        <b>{stateNames[item.state]}</b>
      </button>
    </li>)}</ul>
  </section>;
}
