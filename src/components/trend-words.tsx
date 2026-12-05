'use client';
import { useEffect, useState } from 'react';
import { RefreshCw, TrendingUp } from 'lucide-react';
import { geminiErrorMessage, trendsInBrowser } from '@/lib/gemini-browser';

type Word = { word: string; meaning: string; example: string };
type State = { words: Word[]; active: string[]; disabled: string[]; sources: { title: string; url: string }[]; refreshedAt: number | null; owner: boolean; browser: boolean; connected: boolean };

// Pengaturan → AI Gemini: this month's viral TikTok words. Asiko looks them up with Google once a week; the writers
// (caption, spoken lines, Autopilot) may use at most one per video, never in the call to action. The owner can
// switch off a word that does not suit the brand.
export function TrendWords() {
  const [state, setState] = useState<State>();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const load = () => fetch('/api/ai/trends', { cache: 'no-store' }).then(r => r.ok ? r.json() : undefined).then(setState).catch(() => undefined);
  useEffect(() => { void load(); }, []);
  if (!state?.owner) return null;
  async function refresh() {
    setBusy(true); setNote('');
    try {
      if (state?.browser) { const count = await trendsInBrowser(); setNote(`${count} kata viral ditemukan.`); }
      else {
        const response = await fetch('/api/ai/trends', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
        const value = await response.json().catch(() => ({}));
        if (response.status === 409 && value.code === 'browser') { const count = await trendsInBrowser(); setNote(`${count} kata viral ditemukan.`); }
        else if (!response.ok) setNote(value.message ?? 'Belum berhasil, coba lagi.');
        else setNote(`${value.saved} kata viral ditemukan.`);
      }
      await load();
    } catch (error) { setNote(geminiErrorMessage(error)); }
    finally { setBusy(false); }
  }
  async function toggle(word: string, disabled: boolean) {
    setState(current => current && { ...current, disabled: disabled ? [...current.disabled, word.toLowerCase()] : current.disabled.filter(item => item !== word.toLowerCase()) });
    await fetch('/api/ai/trends', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ word, disabled }) }).catch(() => undefined);
    void load();
  }
  const when = state.refreshedAt ? new Date(state.refreshedAt).toLocaleDateString('id-ID', { dateStyle: 'long' }) : '';
  return <section className="work-card" aria-labelledby="trend-heading">
    <div className="section-title-row"><div><h2 id="trend-heading"><TrendingUp size={18}/> Kosakata viral bulan ini</h2>
      <p className="compact-help">Asiko mencari kata yang sedang viral di TikTok Indonesia lewat Google setiap minggu. Sari dan Bima boleh memakai paling banyak satu kata per video, hanya bila cocok dengan produk, dan tidak pernah di kalimat ajakan. Ketuk kata untuk mematikan atau menyalakannya.</p></div>
      <button type="button" className="btn btn-outline btn-small" disabled={busy || !state.connected} onClick={refresh}><RefreshCw size={15}/> {busy ? 'Mencari…' : 'Perbarui sekarang'}</button></div>
    {!state.connected && <p className="compact-help">Hubungkan Gemini dulu supaya Asiko bisa mencari kata viral.</p>}
    {state.words.length ? <>
      <p className="compact-help">{state.active.length} dari {state.words.length} kata aktif{when ? ` · diperbarui ${when}` : ''}.</p>
      <div className="trend-list">{state.words.map(item => {
        const off = state.disabled.includes(item.word.toLowerCase());
        return <button type="button" key={item.word} className={'chip trend-chip' + (off ? ' is-off' : '')} aria-pressed={!off} title={`${item.meaning}. Contoh: ${item.example}`} onClick={() => toggle(item.word, !off)}>
          <b>{item.word}</b> <span>{item.meaning}</span></button>;
      })}</div>
      {!!state.sources.length && <p className="compact-help trend-sources">Sumber: {state.sources.slice(0, 4).map((source, index) => <span key={source.url}>{index ? ' · ' : ''}<a className="text-link" href={source.url} target="_blank" rel="noreferrer">{source.title || 'tautan'}</a></span>)}</p>}
    </> : state.connected && <p className="compact-help">Belum ada daftar. Tekan Perbarui sekarang.</p>}
    {note && <p className="compact-help" role="status">{note}</p>}
  </section>;
}
