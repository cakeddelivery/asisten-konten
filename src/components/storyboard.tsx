'use client';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { StoryboardRow } from '../../connector/flow-prompt.mjs';
import { SubmitButton, SubmitFeedback, busyFeedback, errorFeedback, okFeedback, type SubmitFeedbackState } from './submit-feedback';

const seconds = (value: number) => (Number.isInteger(value) ? String(value) : value.toFixed(1)).replace('.', ',');

type Scene = {
  id: string; key: string; part: string; visual: string; line: string; hook?: string | null;
  state: string; qc: string; qcReason?: string | null; owner: string;
  source?: string | null; machine?: string | null; release?: number | null; briefVersion?: string | null;
  error?: string | null; attempts?: number; qcAttempts?: number; image?: string;
};
type StoryboardData = {
  duration: number; rows: StoryboardRow[]; applies?: boolean; mode?: string;
  gate?: { ok: boolean; code?: string; detail?: string }; scenes?: Scene[];
};

export const sceneQcLabel = (scene: Pick<Scene, 'state' | 'qc' | 'qcReason' | 'owner' | 'attempts' | 'qcAttempts' | 'error' | 'machine'>, gateOk = false) => scene.state !== 'ready'
  ? `Menunggu gambar Flow — dicoba lagi otomatis, akun bergilir${scene.attempts ? ` · percobaan gambar ${scene.attempts} dari 3` : ''}${scene.error ? ` · gagal terakhir: ${scene.error.replace(/^(infra|flow|qc):/, '')}` : ''}${scene.machine ? ` · mesin ${scene.machine}` : ''}…`
  : scene.qc === 'pass' ? 'QC lulus'
  : scene.owner === 'approved' ? `Disetujui pemilik — render boleh jalan${scene.qcReason ? ` (catatan QC sebelumnya: ${scene.qcReason})` : ''}`
  : gateOk ? `Tidak mengunci render video ini${scene.qcReason ? ` (catatan QC lama: ${scene.qcReason})` : ''}`
  : scene.qc === 'fix' ? (scene.qcAttempts ?? 0) >= 3
    ? `Perlu keputusan pemilik sesudah 3× regenerate otomatis: ${scene.qcReason ?? 'produk beda dengan foto'}`
    : `Gagal QC: ${scene.qcReason ?? 'produk beda dengan foto'} — digambar ulang otomatis dengan alasan ini, tanpa menunggu pemilik`
  : `Belum terverifikasi: ${scene.qcReason ?? 'QC belum jalan'} — QC sistem mencoba lagi otomatis`;
/**
 * "Setujui storyboard & render" only unlocks the render when every scene is
 * ready and QC-passed and the gate is merely waiting for the owner
 * (storyboard_owner_pending). While QC still locks the render — a scene
 * failed/unverified, still being drawn, or queued for regenerate — the
 * button is shown disabled with the exact reason instead of looking
 * clickable and then failing (or overriding a QC rejection in one click).
 * The per-scene "Setujui" remains the deliberate owner override.
 */
export function storyboardApproveState(
  gate: { ok: boolean; code?: string; detail?: string } | undefined,
  mode?: string,
): { visible: boolean; disabled: boolean; reason: string } {
  if (!gate || gate.ok) return { visible: false, disabled: true, reason: '' };
  const visible = mode === 'owner' || gate.code === 'storyboard_qc_fix';
  if (gate.code === 'storyboard_owner_pending')
    return { visible: true, disabled: false, reason: '' };
  const detail = gate.detail ?? 'Storyboard belum lulus.';
  const reason = gate.code === 'storyboard_qc_fix'
    ? `Belum bisa disetujui & render — render terkunci QC: ${detail} Pakai Regenerate agar scene digambar ulang atau perbaiki foto produknya. Scene produk beda foto / fallback komposit tidak pernah bisa disetujui masuk render.`
    : gate.code === 'storyboard_qc_unverified' || gate.code === 'storyboard_qc_regenerate'
    ? `Belum bisa disetujui & render — sistem masih bekerja: ${detail}`
    : `Belum bisa disetujui & render: ${detail} Tombol aktif sesudah semua scene selesai digambar dan lulus QC.`;
  return { visible, disabled: true, reason };
}

const sourceLabel = (scene: Scene) => scene.source === 'flow'
  ? `Dibuat di Flow${scene.machine ? ` · ${scene.machine}` : ''}${scene.release ? ` · rilis ${scene.release}` : ''}${scene.briefVersion ? ` · brief ${scene.briefVersion}` : ''}`
  : scene.source === 'server-fallback' ? `Fallback komposit foto produk yang sama untuk semua scene — bukan shot ini. Flow gagal${scene.error ? ': ' + scene.error.replace(/^flow:/, '') : ''}${scene.attempts ? ` sesudah ${scene.attempts} percobaan` : ''}. Regenerate untuk gambar Flow yang berbeda.`
  : 'Belum digambar';

// The storyboard of a saved draft: script rows plus one still image per scene
// and the Flow thumbnail, drawn from the real product photo and QC'd before
// any video credit is spent. The owner can approve or regenerate each scene.
export function Storyboard({ draftId, version, fallback, onDone }: { draftId: string; version?: string; fallback: ReactNode; onDone?: () => void }) {
  const [state, setState] = useState<StoryboardData | 'loading' | 'none'>('loading');
  const [busy, setBusy] = useState('');
  const [feedback, setFeedback] = useState<SubmitFeedbackState>(null);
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
  // Every click shows its work right beside the button: spinner + busy
  // label while sending, then success (popup closes for render) or the
  // exact failure — never a silent no-op.
  const post = async (body: object) => {
    const response = await fetch('/api/production/storyboard', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body) }).catch(() => undefined);
    const value = await response?.json().catch(() => undefined) as
      { ok?: boolean; created?: number; code?: string; gate?: { ok: boolean; detail?: string; code?: string } } | undefined;
    return { ok: !!response?.ok && value?.ok !== false, value };
  };
  const act = async (action: 'approve' | 'regenerate', sceneId: string) => {
    if (busy) return;
    setBusy(sceneId + ':' + action);
    setFeedback(busyFeedback(action === 'approve' ? 'Menyetujui scene…' : 'Mengirim regenerate scene ke Flow…'));
    const { ok, value } = await post({ action, sceneId });
    setBusy('');
    if (ok) {
      setFeedback(okFeedback(action === 'approve' ? 'Scene disetujui.' : 'Regenerate masuk antrean — scene digambar ulang di Flow.'));
      load();
    } else setFeedback(errorFeedback(value?.gate?.detail ?? 'Belum berhasil. Coba lagi sebentar.'));
  };
  const actAll = async (action: 'approve_all' | 'regenerate_blocking' | 'render_now') => {
    if (busy) return;
    setBusy(action);
    setFeedback(busyFeedback(action === 'render_now' ? 'Memasukkan render ke antrean…'
      : action === 'approve_all' ? 'Menyetujui storyboard dan memasukkan render ke antrean…'
      : 'Mengirim regenerate scene yang menghambat ke Flow…'));
    const { ok, value } = await post({ action, draftId });
    setBusy('');
    if (ok) {
      setFeedback(okFeedback(action === 'regenerate_blocking'
        ? 'Regenerate masuk antrean — scene digambar ulang otomatis.'
        : 'Render masuk antrean — video dibuat otomatis, tidak perlu menunggu di sini.'));
      load();
      // Render queued: show the success briefly, then close the popup so
      // the click visibly finished instead of leaving a dead modal.
      if (action !== 'regenerate_blocking' && onDone) setTimeout(onDone, 1200);
    } else setFeedback(errorFeedback(value?.gate?.detail
      ?? (action === 'render_now' ? 'Render belum bisa jalan. Periksa alasan di atas lalu coba lagi.' : 'Belum berhasil. Coba lagi sebentar.')));
  };
  const approve = storyboardApproveState(state.gate, state.mode);
  return <div className="draft-preview storyboard">
    <h3>Storyboard · {state.duration} detik</h3>
    <p className="compact-help">{state.mode === 'owner'
      ? 'Gambar tiap scene + thumbnail dibuat di Flow dari foto produk asli dan di-QC sebelum kredit video Flow dipakai. Scene gagal QC digambar ulang otomatis dengan alasan QC; render terkunci sampai storyboard lulus dan kamu setujui.'
      : 'QC storyboard oleh sistem: scene lulus langsung render, scene gagal QC digambar ulang otomatis dengan alasan QC, yang belum terverifikasi di-QC lagi otomatis. Tinjau hanya opsional; kamu hanya diminta keputusan bila regenerate otomatis habis.'}</p>
    {state.applies && state.gate && <p role="status" className={state.gate.ok ? 'compact-help' : 'compact-help storyboard-locked'}>
      {state.gate.ok ? ((state.scenes ?? []).some(scene => scene.qc !== 'pass') ? 'Storyboard tidak mengunci render video ini — scene yang catatan QC-nya belum lulus sudah disetujui pemilik atau storyboard tidak lagi menjadi gerbang video yang sudah jadi.' : 'Storyboard lulus — render video boleh jalan.') : `Render video terkunci: ${state.gate.detail ?? state.gate.code}`}
    </p>}
    {state.applies && <span className="storyboard-actions">
      {state.gate && !state.gate.ok && <>
        {approve.visible &&
        <SubmitButton className="btn btn-primary btn-small" busy={busy === 'approve_all'} busyLabel="Menyetujui…"
          disabled={!!busy || approve.disabled} title={approve.disabled ? approve.reason : undefined}
          aria-describedby={approve.disabled ? 'storyboard-approve-reason' : undefined}
          onClick={() => void actAll('approve_all')}>Setujui storyboard &amp; render</SubmitButton>}
        <SubmitButton className="btn btn-small btn-outline" busy={busy === 'regenerate_blocking'} busyLabel="Mengirim…" disabled={!!busy}
          onClick={() => void actAll('regenerate_blocking')}>Regenerate</SubmitButton>
      </>}
      {state.gate?.ok && <SubmitButton className="btn btn-primary btn-small" busy={busy === 'render_now'} busyLabel="Memasukkan ke antrean…" disabled={!!busy}
        onClick={() => void actAll('render_now')}>Render sekarang</SubmitButton>}
    </span>}
    {state.applies && approve.visible && approve.disabled &&
      <p id="storyboard-approve-reason" role="status" className="compact-help storyboard-locked">{approve.reason}</p>}
    <SubmitFeedback feedback={feedback}/>
    {!!state.scenes?.length && <div className="storyboard-scenes">
      {state.scenes.map(scene => <figure className="storyboard-scene" key={scene.id}>
        {scene.image
          ? <img src={scene.image} alt={scene.part} loading="lazy"/>
          : <div className="storyboard-scene-empty">{scene.state === 'failed' ? 'Gagal digambar' : 'Menunggu Flow…'}</div>}
        <figcaption>
          <b>{scene.part}</b>
          {scene.hook && <span>Hook: “{scene.hook}”</span>}
          <span>{sceneQcLabel(scene, !!state.gate?.ok)}</span>
          <small>{sourceLabel(scene)}{scene.owner === 'approved' ? ' · disetujui pemilik' : ''}</small>
          <span className="storyboard-actions">
            {/* Approve only ever for a QC-pass Flow still: a differing
                product, an unverified still and a server-fallback
                composite can never be approved into the render. */}
            {(state.mode === 'owner' && scene.state === 'ready' && scene.qc === 'pass' && scene.source !== 'server-fallback') &&
            <SubmitButton className="btn btn-primary btn-small" busy={busy === scene.id + ':approve'} busyLabel="Menyetujui…" disabled={!!busy || scene.state !== 'ready' || scene.owner === 'approved'}
              onClick={() => void act('approve', scene.id)}>Setujui</SubmitButton>}
            <SubmitButton className="btn btn-small btn-outline" busy={busy === scene.id + ':regenerate'} busyLabel="Mengirim…" disabled={!!busy}
              onClick={() => void act('regenerate', scene.id)}>Regenerate</SubmitButton>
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
