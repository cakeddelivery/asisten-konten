'use client';
import { useState } from 'react';
import { ImageOff, RotateCw } from 'lucide-react';

// A stored photo thumbnail that never sits as a silent grey box: one automatic retry (a momentary 502 during a
// deploy used to leave it blank forever), then a clear placeholder with a manual reload.
export function MediaThumb({ id, alt }: { id: string; alt: string }) {
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  if (failed) return <span className="media-thumb-failed" role="img" aria-label={`${alt}: foto tidak bisa dimuat`}>
    <ImageOff size={20}/><small>Foto tidak bisa dimuat. Unggah ulang bila tetap gagal.</small>
    <button type="button" className="btn btn-ghost btn-small" onClick={() => { setFailed(false); setAttempt(value => value + 1); }}><RotateCw size={13}/> Muat ulang</button>
  </span>;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={`/api/media/${id}${attempt ? `?retry=${attempt}` : ''}`} alt={alt} loading="lazy"
    onError={() => attempt < 1 ? setAttempt(1) : setFailed(true)}/>;
}
