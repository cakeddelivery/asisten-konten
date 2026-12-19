'use client';
import { createContext, useContext, useEffect, useRef, useState, type CSSProperties, type MouseEvent } from 'react';
import { Play } from 'lucide-react';
import { Monogram } from './brand';

// Klik video = langsung layar penuh (permintaan pemilik 2026-12-18):
// video 9:16 ditonton penuh, bukan terjebak di kartu/popup kecil.
// requestFullscreen harus dari gestur klik itu sendiri; iOS Safari memakai
// webkitEnterFullscreen. Gagal fullscreen tidak menghentikan putar.
export function FullscreenVideo({ src, autoPlay, className, style, ariaLabel }: {
  src: string; autoPlay?: boolean; className?: string; style?: CSSProperties; ariaLabel?: string;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  function onClick(event: MouseEvent<HTMLVideoElement>) {
    const video = ref.current ?? event.currentTarget;
    if (document.fullscreenElement === video) return;
    void video.play().catch(() => undefined);
    const anyVideo = video as HTMLVideoElement & { webkitEnterFullscreen?: () => void };
    if (video.requestFullscreen) void video.requestFullscreen().catch(() => undefined);
    else anyVideo.webkitEnterFullscreen?.();
  }
  return <video ref={ref} src={src} controls playsInline autoPlay={autoPlay} preload="metadata"
    className={className} style={style} aria-label={ariaLabel} onClick={onClick}/>;
}

// Photos the user stored for their products, by product id: the product photo from Pustaka visual first,
// otherwise the first reference photo from Produk. Both live in this browser's IndexedDB.
type Photos = Record<string, string>;
const ThumbContext = createContext<{ photos: Photos; privateMode: boolean }>({ photos: {}, privateMode: false });

function readStore<T>(name: string, store: string) {
  return new Promise<T[]>(resolve => {
    try {
      const open = indexedDB.open(name, 1);
      open.onupgradeneeded = () => open.result.createObjectStore(store, { keyPath: 'id' });
      open.onerror = () => resolve([]);
      open.onsuccess = () => {
        const db = open.result;
        try {
          const request = db.transaction(store, 'readonly').objectStore(store).getAll();
          request.onsuccess = () => { resolve(request.result as T[]); db.close(); };
          request.onerror = () => { resolve([]); db.close(); };
        } catch { resolve([]); db.close(); }
      };
    } catch { resolve([]); }
  });
}

export function ThumbProvider({ privateMode, children }: { privateMode: boolean; children: React.ReactNode }) {
  const [photos, setPhotos] = useState<Photos>({});
  useEffect(() => {
    let urls: string[] = [];
    let cancelled = false;
    // Signed in: product photos are on the server; the first photo of each product is its cover.
    if (privateMode) {
      const load = () => fetch('/api/media?covers=1', { cache: 'no-store' }).then(r => r.ok ? r.json() : { covers: {} })
        .then(data => { if (!cancelled) setPhotos(Object.fromEntries(Object.entries(data.covers as Record<string, string>).map(([product, id]) => [product, '/api/media/' + id]))); })
        .catch(() => undefined);
      void load();
      addEventListener('asiko:photos', load);
      return () => { cancelled = true; removeEventListener('asiko:photos', load); };
    }
    void Promise.all([
      readStore<{ kind: string; target: string; file: File }>(privateMode ? 'asko-private-media' : 'asko-demo-media', 'assets'),
      readStore<{ productId: string; file: File }>('asko-product-references', 'files'),
    ]).then(([media, references]) => {
      if (cancelled) return;
      const next: Photos = {};
      for (const item of references) if (item.productId && item.file && !next[item.productId]) next[item.productId] = URL.createObjectURL(item.file);
      for (const item of media) if (item.kind === 'product' && item.file) {
        if (next[item.target]) URL.revokeObjectURL(next[item.target]);
        next[item.target] = URL.createObjectURL(item.file);
      }
      urls = Object.values(next);
      setPhotos(next);
    });
    return () => { cancelled = true; urls.forEach(url => URL.revokeObjectURL(url)); };
  }, [privateMode]);
  return <ThumbContext.Provider value={{ photos, privateMode }}>{children}</ThumbContext.Provider>;
}

export type ThumbTone = 'ok' | 'warn' | 'bad' | 'accent' | 'plain';
const gradients = [
  'linear-gradient(160deg,#FF7A2E 0%,#D94600 100%)',
  'linear-gradient(160deg,#2A2D34 0%,#181A1F 100%)',
  'linear-gradient(160deg,#FF5A00 0%,#181A1F 120%)',
  'linear-gradient(160deg,#5A4A3F 0%,#241B16 100%)',
  'linear-gradient(160deg,#D94600 0%,#5C1E00 100%)',
  'linear-gradient(160deg,#3B3F48 0%,#D94600 140%)',
];
function hash(value: string) { let h = 0; for (const c of value) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h); }
// Drafts whose server still failed once; no need to ask again on every render.
const missing = new Set<string>();

// A 9:16 cover for one video. Order: a still from the finished video (private workspace only),
// the product photo, then a branded cover with the title. `status` is the small label on top.
export function VideoThumb({ draftId, title, productId, status, tone = 'plain', duration, rendering, playable, onPlay, size, className, video, src }: {
  draftId?: string; title: string; productId?: string; status?: string; tone?: ThumbTone; duration?: string;
  rendering?: boolean; playable?: boolean; onPlay?: () => void; size?: 'sm' | 'md'; className?: string; video?: string; src?: string;
}) {
  const { photos, privateMode } = useContext(ThumbContext);
  const remote = !src && privateMode && draftId && !missing.has(draftId) ? `/api/integrations/tiktok/schedule?thumb=${draftId}` : undefined;
  const [failed, setFailed] = useState(false);
  const image = src ?? (remote && !failed ? remote : undefined) ?? (productId ? photos[productId] : undefined);
  const classes = ['thumb', size ? 'thumb-' + size : '', className ?? ''].join(' ');
  const inner = <>
    {video ? <FullscreenVideo src={video} autoPlay/> : <>
      <span className="thumb-fallback" style={{ ['--g' as string]: gradients[hash(title) % gradients.length] }} aria-hidden="true">
        <Monogram mono="#fff"/>
        <span className="thumb-initial">{title.trim().charAt(0).toUpperCase() || 'A'}</span>
      </span>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {image && <img src={image} alt="" loading="lazy" decoding="async" onError={() => { if (remote && image === remote) { missing.add(draftId!); setFailed(true); } }}/>}
      {status && <span className="thumb-status" data-tone={tone}><i/>{status}</span>}
      {duration && !status && <span className="thumb-duration">{duration}</span>}
      <span className="thumb-hook">{title}</span>
      {playable && <span className="thumb-play" aria-hidden="true"><Play size={size === 'sm' ? 11 : 18} fill="currentColor"/></span>}
      {rendering && <span className="thumb-progress" aria-hidden="true"/>}
    </>}
  </>;
  if (onPlay && !video) return <button type="button" className={classes} onClick={onPlay} aria-label={`Putar video ${title}`}>{inner}</button>;
  return <span className={classes} role="img" aria-label={`Sampul video ${title}`}>{inner}</span>;
}
