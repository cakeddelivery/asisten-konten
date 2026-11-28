'use client';

import type { TikTokUploadRecord } from '@/lib/tiktok';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { maxTikTokVideoBytes } from '@/lib/tiktok-video';

export function TikTokUpload({ disabled, canUpload, onBusy }: { disabled: boolean; canUpload: boolean; onBusy: (value: boolean) => void }) {
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ message: string; success?: boolean }>();
  const [history, setHistory] = useState<TikTokUploadRecord[]>();
  const [historyError, setHistoryError] = useState(false);
  async function loadHistory() {
    try {
      const response = await fetch('/api/integrations/tiktok/upload', { cache: 'no-store' });
      if (!response.ok) throw new Error('History unavailable');
      setHistory(await response.json());
      setHistoryError(false);
    } catch {
      setHistoryError(true);
    }
  }
  useEffect(() => { void loadHistory(); }, []);
  const [checking, setChecking] = useState(false);

  async function checkStatus(id: string) {
    setChecking(true);
    try {
      const response = await fetch('/api/integrations/tiktok/upload', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ publishId: id }), redirect: 'error',
      });
      if (response.status === 409) {
        setFeedback({ message: 'Sambungkan akun TikTok yang digunakan untuk kiriman ini.' });
        return;
      }
      if (!response.ok) throw new Error('Status unavailable');
      await loadHistory();
      const { status, failReason } = await response.json();
      if (status === 'SEND_TO_USER_INBOX') {
        setFeedback({ success: true, message: 'TikTok melaporkan video sudah dikirim. Buka Kotak Masuk di aplikasi TikTok untuk melanjutkan.' });
      } else if (status === 'FAILED') {
        setFeedback({ message: failReason ? `TikTok melaporkan pengiriman gagal (${failReason}).` : 'TikTok melaporkan pengiriman gagal.' });
      } else if (status === 'PUBLISH_COMPLETE') {
        setFeedback({ success: true, message: 'TikTok melaporkan video sudah diterbitkan.' });
      } else {
        setFeedback({ success: true, message: `Status dari TikTok: ${status}. Cek lagi sebelum mengirim ulang.` });
      }
    } catch {
      setFeedback({ message: 'Status video belum bisa diperiksa. Coba cek status lagi sebelum mengirim ulang.' });
    } finally {
      setChecking(false);
    }
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current || disabled) return;
    const form = event.currentTarget;
    const file = new FormData(form).get('video');
    if (!(file instanceof File) || !file.size || !file.name.toLowerCase().endsWith('.mp4') || file.size > maxTikTokVideoBytes) {
      setFeedback({ message: 'Pilih video MP4 dengan ukuran maksimal 32 MB.' });
      return;
    }
    sending.current = true;
    setBusy(true);
    onBusy(true);
    setFeedback(undefined);
    try {
      const response = await fetch('/api/integrations/tiktok/upload', {
        method: 'POST', headers: { 'Content-Type': 'video/mp4', 'X-Asko-File-Name': encodeURIComponent(file.name) }, body: file, redirect: 'error',
      });
      if (response.ok) {
        const { publishId: id } = await response.json();
        if (typeof id !== 'string') throw new Error('Missing publish ID');
        form.reset();
        await checkStatus(id);
      } else if (response.status === 409) {
        setFeedback({ message: 'Sambungkan ulang akun dan beri izin unggah video.' });
      } else if (response.status === 413 || response.status === 415) {
        setFeedback({ message: 'File terlalu besar atau formatnya tidak valid. Coba video MP4 yang lebih kecil.' });
      } else {
        throw new Error('Upload could not be confirmed');
      }
    } catch {
      setFeedback({ message: 'Unggahan belum bisa dikonfirmasi. Periksa notifikasi TikTok sebelum mencoba lagi.' });
    } finally {
      await loadHistory();
      sending.current = false;
      setBusy(false);
      onBusy(false);
    }
  }

  return <form onSubmit={send} aria-busy={busy || checking}>
    {canUpload && <fieldset disabled={disabled || busy || checking}>
      <label htmlFor="tiktok-video">Video TikTok (MP4, maksimal 32 MB)</label>
      <input id="tiktok-video" name="video" type="file" accept=".mp4,video/mp4" required />
      <button className="btn btn-dark" type="submit">{busy ? 'Mengirim video…' : 'Kirim ke TikTok'}</button>
    </fieldset>}
    {feedback && <p role={feedback.success ? 'status' : 'alert'}>{feedback.message}</p>}
    <h3>Riwayat unggahan TikTok</h3>
    {historyError && <p role="alert">Riwayat belum bisa dibuka. <button type="button" onClick={() => void loadHistory()}>Muat ulang</button></p>}
    {!historyError && !history && <p>Memuat riwayat…</p>}
    {history?.length === 0 && <p>Belum ada unggahan tercatat.</p>}
    {history?.map(record => {
      const sentAt = new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Asia/Jakarta' }).format(new Date(record.sentAt)) + ' WIB';
      const details = [
        'File: ' + record.fileName, 'Akun: ' + record.account, 'Waktu kirim: ' + sentAt,
        'Publish ID: ' + record.publishId, 'Status: ' + record.status,
        record.logId && 'TikTok Log ID: ' + record.logId, record.failReason && 'Alasan gagal: ' + record.failReason,
      ].filter(Boolean).join('\n');
      return <details key={record.publishId} className="draft-preview">
        <summary>{record.fileName} · {record.account} · {record.status}</summary>
        <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{details}</p>
        <button className="btn" type="button" disabled={!canUpload || disabled || busy || checking}
          onClick={() => void checkStatus(record.publishId)}>Cek status TikTok</button>
        <button className="btn" type="button" onClick={async () => {
          try {
            await navigator.clipboard.writeText(details);
            setFeedback({ success: true, message: 'Detail dukungan disalin.' });
          } catch {
            setFeedback({ message: 'Clipboard tidak tersedia. Pilih dan salin teks detail di riwayat.' });
          }
        }}>Salin detail dukungan</button>
      </details>;
    })}
  </form>;
}
