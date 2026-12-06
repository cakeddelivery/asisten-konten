'use client';
import { useEffect, useState, type ReactNode } from 'react';
import type { StoryboardRow } from '../../connector/flow-prompt.mjs';

const seconds = (value: number) => (Number.isInteger(value) ? String(value) : value.toFixed(1)).replace('.', ',');

// The storyboard of a saved draft, exactly as Flow gets it (lib/storyboard). Until it can be read (a draft not yet
// saved, a dashboard without production) the brief's own summary is shown instead, under its own name.
export function Storyboard({ draftId, version, fallback }: { draftId: string; version?: string; fallback: ReactNode }) {
  const [state, setState] = useState<{ duration: number; rows: StoryboardRow[] } | 'loading' | 'none'>('loading');
  useEffect(() => {
    let live = true;
    setState('loading');
    fetch(`/api/production/storyboard?draft=${encodeURIComponent(draftId)}`, { cache: 'no-store' })
      .then(response => response.ok ? response.json() : undefined)
      .then(value => { if (live) setState(value?.rows?.length ? value : 'none'); })
      .catch(() => { if (live) setState('none'); });
    return () => { live = false; };
  }, [draftId, version]);
  if (state === 'none') return <>{fallback}</>;
  if (state === 'loading') return <div className="draft-preview storyboard"><h3>Storyboard</h3><p className="compact-help">Menyiapkan storyboard…</p></div>;
  return <div className="draft-preview storyboard">
    <h3>Storyboard · {state.duration} detik</h3>
    <p className="compact-help">Ini naskah persis yang dikirim ke Flow: waktu, gambar, dan ucapan model. Flow layanan luar, jadi hasil videonya bisa sedikit berbeda.</p>
    <div className="storyboard-table" role="table" aria-label="Storyboard video">
      <div className="storyboard-row storyboard-head" role="row"><span role="columnheader">Babak</span><span role="columnheader">Waktu</span><span role="columnheader">Visual</span><span role="columnheader">Ucapan</span></div>
      {state.rows.map((row, index) => <div className="storyboard-row" role="row" key={index}>
        <span role="cell"><b>{row.part}</b></span>
        <span role="cell">{seconds(row.start)}–{seconds(row.end)} dtk<br/><small>Klip {row.clip}</small></span>
        <span role="cell">{row.visual}</span>
        <span role="cell">“{row.line}”</span>
      </div>)}
    </div>
  </div>;
}
