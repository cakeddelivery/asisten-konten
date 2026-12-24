'use client';

import { useCallback, useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import type { ErrorCleanupGroup, ErrorCleanupPreview } from '@/lib/error-cleanup';
import { SubmitButton, SubmitFeedback, busyFeedback, errorFeedback, okFeedback, type SubmitFeedbackState } from './submit-feedback';

type Props = {
  profileId?: string;
  accountRef?: string;
  compact?: boolean;
};

const kindLabel = (kind: string, azkaMode = false) => kind === 'render_failed' ? (azkaMode ? 'Gagal dibuat azka' : 'Render gagal') : 'Posting berhenti';

// Admin-only cleanup entry point. The preview is fetched from the server for
// one business profile + TikTok account; deletion sends back only the ids
// shown here and requires a second explicit confirmation click.
export function ErrorCleanup({ profileId, accountRef, compact = false, azkaMode = false }: Props & { azkaMode?: boolean }) {
  const [preview, setPreview] = useState<ErrorCleanupPreview | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<SubmitFeedbackState>(null);

  const load = useCallback(async () => {
    const params = new URLSearchParams();
    if (profileId) params.set('profileId', profileId);
    if (accountRef) params.set('accountRef', accountRef);
    const response = await fetch('/api/production/cleanup-errors?' + params.toString(), { cache: 'no-store' });
    if (!response.ok) throw new Error('preview_failed');
    return await response.json() as ErrorCleanupPreview;
  }, [profileId, accountRef]);

  useEffect(() => {
    let alive = true;
    load().then(value => { if (alive) setPreview(value); }).catch(() => { if (alive) setPreview(null); });
    return () => { alive = false; };
  }, [load]);

  if (!preview || (!preview.total && !preview.blockedTotal)) return null;

  const clean = async (group: ErrorCleanupGroup) => {
    const draftIds = group.items.filter(item => !item.blocked).map(item => item.draftId);
    if (!draftIds.length || busy) return;
    setBusy(true);
    setMessage(busyFeedback('Membersihkan konten error…'));
    try {
      const response = await fetch('/api/production/cleanup-errors', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          confirm: true,
          draftIds,
          scope: {
            profileId: group.profileId,
            ...(group.accountRef ? { accountRef: group.accountRef } : {}),
          },
        }),
      });
      const result = await response.json().catch(() => ({})) as { deleted?: number; code?: string };
      if (!response.ok) throw new Error(result.code ?? 'cleanup_failed');
      setMessage(okFeedback(`${result.deleted ?? draftIds.length} konten error Profil ${group.profileName} (${group.accountLabel}) sudah dibersihkan.`));
      setPreview(await load());
      window.setTimeout(() => window.location.reload(), 900);
    } catch {
      setMessage(errorFeedback('Pembersihan dibatalkan karena data berubah atau ada job aktif. Muat ulang preview lalu periksa lagi.'));
      try { setPreview(await load()); } catch { /* keep the last preview */ }
    } finally {
      setBusy(false);
    }
  };

  return <section className="work-card compact-status failed-videos" role="region" aria-label="Bersihkan konten error">
    <span className="pill pill-bad">{preview.total} konten error bisa dibersihkan</span>
    <p className="compact-help">
      {azkaMode ? 'Hanya draft gagal dibuat dan posting berhenti per profil/akun.' : 'Hanya draft render gagal dan posting berhenti per profil/akun.'} Draft sehat, terjadwal, sedang berjalan,
      sudah tayang, produk, dan profil bisnis tidak dihapus.
      {preview.blockedTotal > 0 && ` ${preview.blockedTotal} konten ditahan karena job-nya masih aktif.`}
    </p>
    {!open
      ? <button type="button" className="btn btn-small btn-outline" onClick={() => setOpen(true)}>
          <Trash2 size={15}/> Bersihkan konten error
        </button>
      : preview.groups.map(group => <div key={`${group.profileId}:${group.accountRef ?? ''}`} className="pc-pop-item" data-failed>
          <p className="compact-help">
            <b>Profil {group.profileName} ({group.accountLabel})</b> · {group.count} bisa dihapus
            {' '}({group.renderFailed} {azkaMode ? 'gagal dibuat' : 'render gagal'}, {group.postFailed} posting berhenti)
            {group.blockedCount > 0 && ` · ${group.blockedCount} ditahan job aktif`}
          </p>
          <ul className="compact-help">
            {group.items.map(item => <li key={item.draftId}>
              {item.title} — {kindLabel(item.kind, azkaMode)}{azkaMode ? '' : ` (${item.reason})`}
              {item.blocked && ` — tidak dihapus: ${item.blockedReason ?? 'job masih aktif'}`}
            </li>)}
          </ul>
          {group.count > 0 && <SubmitButton className="btn btn-small btn-primary" busy={busy} busyLabel="Membersihkan…"
            onClick={() => void clean(group)}>
            <Trash2 size={15}/> {`Ya, hapus ${group.count} konten error ini`}
          </SubmitButton>}
        </div>)}
    {open && <button type="button" className="btn btn-small btn-outline" disabled={busy} onClick={() => setOpen(false)}>
      Batal
    </button>}
    <SubmitFeedback feedback={message}/>
    {compact && <span className="compact-help">Preview selalu dicek ulang server sebelum penghapusan.</span>}
  </section>;
}
