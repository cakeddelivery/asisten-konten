'use client';
import { useEffect, useState } from 'react';
import { Copy, ShoppingCart, Trash2 } from 'lucide-react';

type Connection = { openId: string; username: string; userType: string; canPost: boolean; expired: boolean };
type Product = { id: string; title: string; image?: string; shop?: string; price?: string };
const results: Record<string, string> = {
  connected: 'Akun TikTok Shop tersambung. Aktifkan keranjang kuning di Produksi profil.',
  missing_scope: 'Tersambung, tetapi izin posting video (Content Posting) tidak dicentang. Sambungkan ulang dan centang semua izin.',
  not_creator: 'Akun ini bukan creator TikTok Shop. Pakai akun creator/affiliate atau akun marketing toko.',
  cancelled: 'Penyambungan dibatalkan.', failed: 'Penyambungan gagal. Coba lagi.', invalid: 'Tautan penyambungan kedaluwarsa. Coba lagi.',
  unconfigured: 'API TikTok Shop (opsional) belum diatur di server (App key/secret Partner Center). Ini bukan blocker browser: posting dan keranjang kuning lewat Chrome TikTok Studio tetap jalan.',
};
const types: Record<string, string> = { TIKTOK_SHOP_CREATOR: 'Creator affiliate', TIKTOK_MARKETING_ACCOUNT: 'Akun marketing toko', TIKTOK_SHOP_OFFICIAL_ACCOUNT: 'Akun resmi toko' };

// Akun & koneksi → TikTok Shop: connect creators for shoppable videos (yellow cart) and look up product IDs.
export function TikTokShopSettings({ onChange }: { onChange?: (connections: Connection[]) => void }) {
  const [state, setState] = useState<{ configured: boolean; missing?: string[]; connections: Connection[] }>();
  const [loadError, setLoadError] = useState(false);
  const [products, setProducts] = useState<Record<string, Product[] | string>>({});
  const [copied, setCopied] = useState('');
  const [notice] = useState(() => typeof location === 'undefined' ? '' : results[new URLSearchParams(location.search).get('shop') ?? ''] ?? '');
  const load = () => fetch('/api/integrations/tiktok-shop', { cache: 'no-store' }).then(r => r.ok ? r.json() : Promise.reject(new Error('load'))).then(value => { setLoadError(false); setState(value); onChange?.(value.connections); }).catch(() => setLoadError(true));
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function remove(item: Connection) {
    if (!confirm(`Putuskan @${item.username || item.openId} dari Asiko?`)) return;
    await fetch('/api/integrations/tiktok-shop?openId=' + encodeURIComponent(item.openId), { method: 'DELETE' });
    void load();
  }
  async function showcase(item: Connection) {
    setProducts(current => ({ ...current, [item.openId]: 'Memuat produk showcase…' }));
    const response = await fetch('/api/integrations/tiktok-shop/products?creator=' + encodeURIComponent(item.openId), { cache: 'no-store' }).catch(() => undefined);
    const value = await response?.json().catch(() => undefined);
    setProducts(current => ({ ...current, [item.openId]: response?.ok ? value.products : 'Produk belum bisa dimuat dari TikTok Shop.' }));
  }

  return <section className="work-card" aria-labelledby="tiktok-shop-heading">
    <h2 id="tiktok-shop-heading"><ShoppingCart size={18}/> TikTok Shop · keranjang kuning</h2>
    <p className="compact-help">Sambungkan akun creator TikTok Shop (affiliate) atau akun marketing toko. Setelah itu, aktifkan keranjang kuning di <a className="text-link" href="#produksi">Produksi profil</a>: video yang produknya punya ID TikTok Shop diposting dengan keranjang kuning dan langsung tayang publik.</p>
    {notice && <p className="work-notice" role="status">{notice}</p>}
    {!state ? <p className="compact-help" role="status">{loadError ? 'Status TikTok Shop belum terbaca. Muat ulang halaman.' : 'Memuat…'}</p> : !state.configured
      ? <p className="work-notice">API TikTok Shop (opsional, non-browser) belum diatur di server{state.missing?.length ? `: env yang kurang ${state.missing.join(', ')}` : ''}. Ini bukan blocker: posting biasa dan keranjang kuning lewat Chrome TikTok Studio tetap jalan tanpa env Partner Center. Bila ingin jalur API, daftarkan app di TikTok Shop Partner Center lalu simpan App key, App secret, dan redirect URI di server (lihat <code>docs/tiktok-shop-setup.md</code>, langkah 4: ganti baris lama, restart, verifikasi configured/missing). Secret jangan dikirim lewat chat.</p>
      : <>
        <p><a className="btn btn-primary" href="/api/integrations/tiktok-shop/connect"><ShoppingCart size={16}/> Sambungkan TikTok Shop</a></p>
        {!state.connections.length ? <p className="compact-help">Belum ada akun TikTok Shop tersambung.</p>
          : <ul className="flow-account-list">{state.connections.map(item => <li key={item.openId}>
            <span>@{item.username || item.openId}<small>{types[item.userType] ?? 'Creator'}{item.canPost ? ' · bisa posting video' : ' · izin posting belum diberikan'}{item.expired ? ' · perlu disambungkan ulang' : ''}</small></span>
            <span className="btn-row"><button type="button" className="btn btn-outline btn-small" onClick={() => void showcase(item)}>Lihat produk</button>
              <button type="button" className="btn btn-outline btn-small" aria-label="Putuskan" onClick={() => void remove(item)}><Trash2 size={15}/></button></span>
            {products[item.openId] !== undefined && <div className="full shop-products">{typeof products[item.openId] === 'string' ? <p className="compact-help">{products[item.openId] as string}</p>
              : !(products[item.openId] as Product[]).length ? <p className="compact-help">Showcase kosong, atau belum ada produk yang siap dipromosikan.</p>
              : (products[item.openId] as Product[]).map(product => <p key={product.id}><span>{product.title}<small>{[product.shop, product.price, 'ID ' + product.id].filter(Boolean).join(' · ')}</small></span>
                <button type="button" className="btn btn-outline btn-small" onClick={() => { void navigator.clipboard?.writeText(product.id); setCopied(product.id); }}><Copy size={14}/> {copied === product.id ? 'Tersalin' : 'Salin ID'}</button></p>)}</div>}
          </li>)}</ul>}
        <p className="compact-help">Tempel ID produk di Produk → produk → Pengaturan lanjutan → ID TikTok Shop.</p>
      </>}
  </section>;
}
