'use client';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { ArrowUpRight, Lightbulb, Search } from 'lucide-react';
import { useGemini } from './gemini-settings';
import { geminiErrorMessage, ideasInBrowser } from '@/lib/gemini-browser';

export type Idea = { title: string; goal: string; audience: string; hook: string; why: string; hashtags: string[]; evergreen: boolean };
type Source = { title: string; url: string };

// Raka in the brief page: ideas from what is trending now (Google Search through the account's Gemini key).
// Picking one fills in the brief form.
export function IdeaFinder({ persona, business, category, products, use }: {
  persona: string; business: string; category: string; products: { name: string; knowledge: string }[]; use: (idea: Idea) => void;
}) {
  const { gemini } = useGemini();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ ideas: Idea[]; sources: Source[] }>();
  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const topic = String(new FormData(event.currentTarget).get('topic') ?? '').trim();
    setBusy(true); setError('');
    try {
      const response = await fetch('/api/ai/ideas', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ topic: topic || undefined, persona, business, category, products: products.slice(0, 6).map(item => ({ name: item.name.slice(0, 100), knowledge: item.knowledge.slice(0, 400) })) }) });
      let data = await response.json();
      if (data.code === 'browser' || data.code === 'location') {
        // Google refuses the Asiko server's region: Raka searches from this browser instead.
        try { data = await ideasInBrowser({ topic: topic || undefined, persona, business, category, products: products.slice(0, 6).map(item => ({ name: item.name.slice(0, 100), knowledge: item.knowledge.slice(0, 400) })) }); }
        catch (error) { setError(geminiErrorMessage(error)); return; }
        if (!data.ideas.length) { setError('Raka belum menemukan ide. Coba lagi atau tulis topik yang lebih jelas.'); return; }
        setResult(data); return;
      }
      if (!response.ok) { setError(data.message ?? 'Raka belum bisa mencari ide. Coba lagi.'); return; }
      setResult(data);
    } catch { setError('Raka belum bisa mencari ide. Coba lagi.'); }
    finally { setBusy(false); }
  }
  if (!gemini) return null;
  if (!gemini.connected) return <section className="work-card idea-card">
    <div className="section-title-row"><div><h2><Lightbulb size={18} style={{ verticalAlign: '-3px' }}/> Ide dari Raka</h2>
      <p className="compact-help">Sambungkan Gemini dengan API key Anda sendiri. Raka mencari tren yang sedang ramai di Google, Sari menulis caption dan naskah.</p></div>
      <Link href="/dashboard/settings#gemini" className="btn btn-outline btn-small">Sambungkan Gemini <ArrowUpRight size={15}/></Link></div>
  </section>;
  return <section className="work-card idea-card" aria-labelledby="idea-heading">
    <h2 id="idea-heading"><Lightbulb size={18} style={{ verticalAlign: '-3px' }}/> Ide dari Raka</h2>
    <p className="compact-help">Raka mencari tren dan momen yang sedang ramai di Indonesia lewat Google, lalu menyarankan 5 ide video untuk usaha Anda.</p>
    <form className="idea-search" onSubmit={search}>
      <input name="topic" maxLength={160} placeholder="Topik (opsional), misalnya: promo akhir tahun" aria-label="Topik ide"/>
      <button className="btn btn-dark" type="submit" disabled={busy}><Search size={16}/> {busy ? 'Raka sedang mencari…' : 'Cari ide'}</button>
    </form>
    {error && <p className="work-notice" role="alert">{error}</p>}
    {result && <>
      <ul className="idea-list">{result.ideas.map((idea, index) => <li key={index}>
        <div>
          <strong>{idea.title}</strong>
          <p>“{idea.hook}”</p>
          <small><span className={'pill ' + (idea.evergreen ? 'pill-plain' : 'pill-accent')}>{idea.evergreen ? 'Evergreen' : 'Sedang relevan'}</span> {idea.why}</small>
          {idea.hashtags.length > 0 && <small className="idea-tags">{idea.hashtags.join(' ')}</small>}
        </div>
        <button type="button" className="btn btn-outline btn-small" onClick={() => use(idea)}>Pakai ide ini</button>
      </li>)}</ul>
      {result.sources.length > 0 && <details className="idea-sources"><summary>Sumber yang dipakai Raka ({result.sources.length})</summary>
        <ul>{result.sources.map(source => <li key={source.url}><a className="text-link" href={source.url} target="_blank" rel="noreferrer">{source.title}</a></li>)}</ul></details>}
    </>}
  </section>;
}
