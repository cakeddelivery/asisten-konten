'use client';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { StoryboardRow } from '../../connector/flow-prompt.mjs';

const seconds = (value: number) => (Number.isInteger(value) ? String(value) : value.toFixed(1)).replace('.', ',');

type Scene = {
  id: string; key: string; part: string; visual: string; line: string; hook?: string | null;
  state: string; qc: string; qcReason?: string | null; owner: string;
  source?: string | null; machine?: string | null; release?: number | null; briefVersion?: string | null;
  error?: string | null; attempts?: number; image?: string;
};
type StoryboardData = {
  duration: number; rows: StoryboardRow[]; applies?: boolean; mode?: string;
  gate?: { ok: boolean; code?: string; detail?: string }; scenes?: Scene[];
};

const qcLabel = (scene: Scene) => scene.state !== 'ready'
  ? `Menunggu gambar Flow${scene.attempts ? ` · percobaan otomatis ${scene.attempts + 1} dari 3` : ''}${scene.error ? ` · gagal sebelumnya: ${scene.error.replace(/^flow:/, '')}` : ''}…`
  : scene.qc === 'pass' ? 'QC lulus'
  : scene.qc === 'fix' ? `Perlu perbaiki: ${scene.qcReason ?? 'produk beda dengan foto'}`
  : `Belum terverifikasi: ${scene.qcReason ?? 'QC belum jalan'}`;
const sourceLabel = (scene: Scene) => scene.source === 'flow'
  ? `Dibuat di Flow${scene.machine ? ` · ${scene.machine}` : ''}${scene.release ? ` · rilis ${scene.release}` : ''}${scene.briefVersion ? ` · brief ${scene.briefVersion}` : ''}`
  : scene.source === 'server-fallback' ? `Fallback komposit foto produk yang sama untuk semua scene — bukan shot ini. Flow gagal${scene.error ? ': ' + scene.error.replace(/^flow:/, '') : ''}${scene.attempts ? ` sesudah ${scene.attempts} percobaan` : ''}. Regenerate untuk gambar Flow yang berbeda.`
  : 'Belum digambar';

// The storyboard of a saved draft: script rows plus one still image per scene
// and the Flow thumbnail, drawn from the real product photo and QC'd before
// any video credit is spent. The owner can approve or regenerate each scene.
export function Storyboard({ draftId, version, fallback }: { draftId: string; version?: string; fallback: ReactNode }) {
  const [state, setState] = useState<StoryboardData | 'loading' | 'none'>('loading');
  const [busy, setBusy] = useState('');
  const load = useCallback(() => {
    fetch(`/api/production/storyboard?draft=${encodeURIComponent(draftId)}`, { cache: 'no-store' })
      .then(response => response.ok ? response.json() : undefined)
      .then(value => setState(value?.rows?.length ? value : 'none'))
      .catch(() => setState('none'));
  }, [draftId]);
  useEffect(() => { setState('loading'); load(); }, [load, version]);
  // While scenes are still being drawn/QC'd, refresh so the gate state is live.
  const pending = state !== 'loading' && state !== 'none'
    && (state.scenes ?? []).some(scene => scene.state !== 'ready' || scene.qc === 'pending');
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(load, 8000);
    return () => clearInterval(timer);
  }, [pending, load]);
  if (state === 'none') return <>{fallback}</>;
  if (state === 'loading') return <div className="draft-preview storyboard"><h3>Storyboard</h3><p className="compact-help">Menyiapkan storyboard…</p></div>;
  const act = async (action: 'approve' | 'regenerate', sceneId: string) => {
    setBusy(sceneId);
    try {
      await fetch('/api/production/storyboard', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, sceneId }) });
      load();
    } finally { setBusy(''); }
  };
  const actAll = async (action: 'approve_all' | 'regenerate_blocking' | 'render_now') => {
    setBusy(action);
    try {
      await fetch('/api/production/storyboard', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, draftId }) });
      load();
    } finally { setBusy(''); }
  };
  return <div className="draft-preview storyboard">
    <h3>Storyboard · {state.duration} detik</h3>
    <p className="compact-help">{state.mode === 'owner'
      ? 'Gambar tiap scene + thumbnail dibuat di Flow dari foto produk asli dan di-QC sebelum kredit video Flow dipakai. Render terkunci sampai storyboard lulus dan kamu setujui.'
      : 'QC storyboard oleh sistem: scene lulus langsung render, scene gagal/belum terverifikasi digambar ulang otomatis. Tinjau hanya opsional; kamu hanya diminta keputusan bila percobaan otomatis habis.'}</p>
    {state.applies && state.gate && <p role="status" className={state.gate.ok ? 'compact-help' : 'compact-help storyboard-locked'}>
      {state.gate.ok ? 'Storyboard lulus — render video boleh jalan.' : `Render video terkunci: ${state.gate.detail ?? state.gate.code}`}
    </p>}
    {state.applies && <span className="storyboard-actions">
      {state.gate && !state.gate.ok && <>
        {(state.mode === 'owner' || state.gate.code === 'storyboard_qc_fix' || state.gate.code === 'storyboard_qc_unverified') &&
        <button type="button" className="btn btn-primary btn-small" disabled={!!busy}
          onClick={() => actAll('approve_all')}>Setujui storyboard &amp; render</button>}
        <button type="button" className="btn btn-small btn-outline" disabled={!!busy}
          onClick={() => actAll('regenerate_blocking')}>Regenerate</button>
      </>}
      {state.gate?.ok && <button type="button" className="btn btn-primary btn-small" disabled={!!busy}
        onClick={() => actAll('render_now')}>Render sekarang</button>}
    </span>}
    {!!state.scenes?.length && <div className="storyboard-scenes">
      {state.scenes.map(scene => <figure className="storyboard-scene" key={scene.id}>
        {scene.image
          ? <img src={scene.image} alt={scene.part} loading="lazy"/>
          : <div className="storyboard-scene-empty">{scene.state === 'failed' ? 'Gagal digambar' : 'Menunggu Flow…'}</div>}
        <figcaption>
          <b>{scene.part}</b>
          {scene.hook && <span>Hook: “{scene.hook}”</span>}
          <span>{qcLabel(scene)}</span>
          <small>{sourceLabel(scene)}{scene.owner === 'approved' ? ' · disetujui pemilik' : ''}</small>
          <span className="storyboard-actions">
            {(state.mode === 'owner' || (scene.state === 'ready' && scene.qc !== 'pass' && (scene.attempts ?? 0) >= 3)) &&
            <button type="button" className="btn btn-primary btn-small" disabled={busy === scene.id || scene.state !== 'ready' || scene.owner === 'approved'}
              onClick={() => act('approve', scene.id)}>Setujui</button>}
            <button type="button" className="btn btn-small btn-outline" disabled={busy === scene.id}
              onClick={() => act('regenerate', scene.id)}>Regenerate</button>
          </span>
        </figcaption>
      </figure>)}
    </div>}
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
