import { randomUUID } from 'node:crypto';
import { shopIdFrom } from './catalog';
import { imageType } from './characters';
import { parseJsonLoose } from './gemini-core';

// "Tambah dari link": the owner pastes a TikTok Shop / Tokopedia product link and Asiko fills the product in for them
// (name, the seller's description, the product ID and its photos). The page is read by a connector, in the owner's
// own Chrome window (in Indonesia, where TikTok Shop and Tokopedia show the product), in a background tab that is
// closed again: it waits on /api/connector/grab for the next link, reads the page and posts what it found. Without a
// connector the Asiko server reads the page itself (less often complete: shops may refuse a server).
// Nothing is saved until the owner checks it and presses "Simpan produk"; until then it lives in memory (30 minutes).

export const GRAB_SEEN_MS = 90_000;           // a connector that asked this recently will take a link
const CLAIM_WAIT_MS = 20_000;                 // a link nobody picks up in this time is read by the server instead
const KEEP_MS = 30 * 60_000;
export const GRAB_MAX_PHOTOS = 8;
const PHOTO_BYTES = 3_000_000;

// What a page says about its product, as read in the page (connector/product-grab.mjs GRAB) or from its HTML.
export type GrabPage = {
  url?: string;
  jsonLd?: unknown[];
  meta?: Record<string, string>;
  dom?: { name?: string; description?: string; price?: string };
  ids?: string[];
  text?: string;
};
export type GrabAnswer = { ok: true; page: GrabPage; photos: Buffer[] } | { ok: false; code: string };
export type GrabbedProduct = { name: string; description: string; price?: number; shopId: string; url: string };

// ---------- making sense of a page ----------

const decode = (text: string) => text
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
const oneLine = (text: unknown, max: number) => typeof text === 'string' ? decode(text).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';

// The seller's description as it reads: its lines are kept (shorter runs of blank lines), markup is dropped, and a
// description longer than Asiko keeps is cut at the end of a line or sentence.
export function cleanDescription(text: unknown, max = 1500) {
  if (typeof text !== 'string') return '';
  let clean = decode(text.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li)>/gi, '\n').replace(/<[^>]*>/g, ''))
    .replace(/\r/g, '').replace(/[\t  ]+/g, ' ').split('\n').map(line => line.trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (clean.length <= max) return clean;
  clean = clean.slice(0, max);
  const cut = Math.max(clean.lastIndexOf('\n'), clean.lastIndexOf('. '));
  return (cut > max * 0.6 ? clean.slice(0, cut + 1) : clean).trim();
}

// "Kaos Polos Premium | Tokopedia" → "Kaos Polos Premium".
export function cleanName(text: unknown) {
  let name = oneLine(text, 300).replace(/\s*[|\-–—]\s*(Tokopedia|TikTok( Shop)?)\b.*$/i, '');
  // Tokopedia's page title: "Jual <product> - <city> - <shop>".
  if (/^Jual\s+/i.test(name)) name = name.replace(/^Jual\s+/i, '').replace(/\s+-\s+[^-]+\s+-\s+[^-]+$/, '');
  return name.trim().slice(0, 100).trim();
}

// "Rp25.000", "Rp 1.250.000", 25000, "25000.00" → rupiah as a whole number.
export function priceOf(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.round(value);
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  const rp = /Rp\s?([\d.]+)(?:,\d{1,2})?/i.exec(text);
  const digits = rp ? rp[1].replace(/\./g, '') : /^\d+(\.\d{1,2})?$/.test(text) ? String(Math.round(Number(text))) : '';
  const price = Number(digits);
  return digits && Number.isFinite(price) && price > 0 && price < 1e11 ? price : undefined;
}

function ldProducts(items: unknown[] | undefined) {
  const found: Record<string, unknown>[] = [];
  const visit = (item: unknown, depth: number) => {
    if (!item || typeof item !== 'object' || depth > 4) return;
    if (Array.isArray(item)) { for (const inner of item) visit(inner, depth + 1); return; }
    const node = item as Record<string, unknown>;
    const type = node['@type'];
    if (type === 'Product' || (Array.isArray(type) && type.includes('Product'))) found.push(node);
    if (node['@graph']) visit(node['@graph'], depth + 1);
  };
  visit(items ?? [], 0);
  return found;
}
function ldPrice(offers: unknown): number | undefined {
  for (const offer of [offers].flat()) {
    if (!offer || typeof offer !== 'object') continue;
    const o = offer as Record<string, unknown>;
    const price = priceOf(o.price) ?? priceOf(o.lowPrice);
    if (price) return price;
  }
  return undefined;
}

// The product a page shows: structured data (JSON-LD) first, then what the page itself shows, then its share tags.
export function productFromGrab(page: GrabPage, link: string): GrabbedProduct {
  const ld = ldProducts(page.jsonLd)[0];
  const meta = page.meta ?? {};
  const name = cleanName(ld?.name) || cleanName(page.dom?.name) || cleanName(meta['og:title']) || cleanName(meta['twitter:title']);
  const descriptions = [cleanDescription(ld?.description), cleanDescription(page.dom?.description), cleanDescription(meta['og:description']), cleanDescription(meta.description)];
  // The longest of them: share tags hold only the start of the description.
  const description = descriptions.reduce((best, next) => next.length > best.length ? next : best, '');
  const price = ldPrice(ld?.offers) ?? priceOf(page.dom?.price) ?? priceOf(meta['product:price:amount']) ?? priceOf(meta['og:price:amount']);
  // The page's address without its tracking part (?extParam=…): product pages are found by their path.
  let url = link;
  try { const page_ = new URL(page.url ?? ''); if (page_.protocol === 'https:') { page_.search = ''; page_.hash = ''; url = page_.href.length <= 500 ? page_.href : link; } } catch { /* the pasted link */ }
  const shopId = shopIdFrom(link) || shopIdFrom(page.url ?? '') || shopIdFrom(url) || shopIdFrom(meta['og:url'] ?? '') || shopIdFrom(meta['al:android:url'] ?? '')
    || (page.ids ?? []).map(id => shopIdFrom(id)).find(Boolean) || '';
  return { name, description, ...(price ? { price } : {}), shopId, url };
}

// The same facts read from a page's HTML (when the Asiko server reads the page itself).
export function pageFromHtml(html: string, url: string): GrabPage {
  const meta: Record<string, string> = {};
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const key = /(?:property|name|itemprop)=["']([^"']+)["']/i.exec(tag)?.[1]?.toLowerCase();
    const value = /content=["']([^"']*)["']/i.exec(tag)?.[1];
    if (key && value !== undefined && !(key in meta)) meta[key] = decode(value);
  }
  const jsonLd: unknown[] = [];
  for (const match of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { jsonLd.push(JSON.parse(match[1].trim())); } catch { /* a broken block is skipped */ }
  }
  const text = html.replace(/\\u002F/gi, '/').replace(/\\\//g, '/');
  const counts = new Map<string, number>();
  for (const match of text.matchAll(/(?:"product_?id"\s*:\s*"?|product_?id=|\/product\/)(17\d{15,20})/gi)) counts.set(match[1], (counts.get(match[1]) ?? 0) + 1);
  const ids = [...counts].sort((a, b) => b[1] - a[1]).map(([id]) => id).slice(0, 3);
  const h1 = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1];
  return { url, meta, jsonLd, ids, ...(h1 ? { dom: { name: oneLine(h1, 200) } } : {}) };
}

// Photo addresses in the structured data and share tags (the connector also reads the page's photo gallery).
export function photoLinks(page: GrabPage) {
  const links: string[] = [];
  const add = (value: unknown) => {
    for (const item of [value].flat()) {
      const link = typeof item === 'string' ? item : item && typeof item === 'object' ? (item as Record<string, unknown>).url ?? (item as Record<string, unknown>).contentUrl : undefined;
      if (typeof link === 'string' && /^https:\/\//i.test(link) && !links.includes(link)) links.push(link);
    }
  };
  add(ldProducts(page.jsonLd)[0]?.image);
  add(page.meta?.['og:image']);
  add(page.meta?.['og:image:secure_url']);
  return links;
}

// Product photos are only ever downloaded from the shops' own image servers (never an address a page could point at
// the owner's machine or network). The connector has the same list (connector/product-grab.mjs).
export const PHOTO_HOSTS = /(^|\.)(tokopedia\.net|tokopedia-static\.net|ibyteimg\.com|byteimg\.com|tiktokcdn\.com|tiktokcdn-us\.com|tiktokcdn-eu\.com|ttcdn-us\.com)$/i;
export function photoAllowed(link: string) {
  try { const url = new URL(link); return url.protocol === 'https:' && !url.username && !url.port && PHOTO_HOSTS.test(url.hostname); } catch { return false; }
}

// ---------- the connector's queue ----------

type Pending = { id: string; link: string; claimed: boolean; resolve: (answer: GrabAnswer) => void };
type Store = { queue: Pending[]; inflight: Map<string, Pending>; waiters: Set<() => void>; seenAt: number; kept: Map<string, Kept> };
const store: Store = ((globalThis as { __asikoProductGrab?: Store }).__asikoProductGrab ??= { queue: [], inflight: new Map(), waiters: new Set(), seenAt: 0, kept: new Map() });

export const grabAvailable = (now = Date.now()) => now - store.seenAt < GRAB_SEEN_MS;

// Hands `link` to a connector and waits for what it read: { ok:false, code:'no_connector' } when none took it.
export function requestGrab(link: string, { waitMs = 90_000 } = {}): Promise<GrabAnswer> {
  return new Promise(resolve => {
    const pending: Pending = { id: 'p' + randomUUID().slice(0, 12), link, claimed: false, resolve: () => {} };
    const finish = (answer: GrabAnswer) => {
      clearTimeout(unclaimed); clearTimeout(overall);
      store.queue = store.queue.filter(item => item !== pending);
      store.inflight.delete(pending.id);
      resolve(answer);
    };
    const unclaimed = setTimeout(() => { if (!pending.claimed) finish({ ok: false, code: 'no_connector' }); }, CLAIM_WAIT_MS);
    const overall = setTimeout(() => finish({ ok: false, code: 'timeout' }), waitMs);
    pending.resolve = finish;
    store.queue.push(pending);
    for (const wake of [...store.waiters]) wake();
  });
}

// The connector's long request: the next link to read, or undefined after `ms`.
export async function takeGrab(ms = 25_000, signal?: AbortSignal) {
  store.seenAt = Date.now();
  if (!store.queue.length) {
    await new Promise<void>(resolve => {
      const done = () => { clearTimeout(timer); store.waiters.delete(done); signal?.removeEventListener('abort', done); resolve(); };
      const timer = setTimeout(done, ms);
      store.waiters.add(done);
      signal?.addEventListener('abort', done);
    });
  }
  store.seenAt = Date.now();
  if (signal?.aborted) return undefined;
  const pending = store.queue.shift();
  if (!pending) return undefined;
  pending.claimed = true;
  store.inflight.set(pending.id, pending);
  return { id: pending.id, link: pending.link };
}

// What the connector read. Photos that are not PNG/JPG/WebP or are too large are left out.
export function finishGrab(id: string, answer: GrabAnswer) {
  const pending = store.inflight.get(id);
  if (!pending) return false;
  pending.resolve(answer.ok ? { ...answer, photos: usablePhotos(answer.photos) } : answer);
  return true;
}

export const usablePhotos = (photos: Buffer[]) => {
  const seen = new Set<string>();
  return photos.filter(photo => {
    if (!imageType(photo) || photo.length > PHOTO_BYTES || photo.length < 2000) return false;
    const key = photo.length + ':' + photo.subarray(0, 64).toString('base64') + photo.subarray(-64).toString('base64');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, GRAB_MAX_PHOTOS);
};

// ---------- what was found, until the owner saves it ----------

// A link is read in the background (a page can take a minute; the dashboard asks every few seconds).
export type GrabState = { space: string; at: number; state: 'reading' } | { space: string; at: number; state: 'failed'; code: string }
  | { space: string; at: number; state: 'done'; product: GrabbedProduct; photos: Buffer[]; source: 'connector' | 'server'; connector?: string };
type Kept = GrabState;

export function keepGrab(space: string, now = Date.now()) {
  for (const [id, kept] of store.kept) if (now - kept.at > KEEP_MS) store.kept.delete(id);
  while (store.kept.size >= 30) store.kept.delete(store.kept.keys().next().value!);
  const id = randomUUID();
  store.kept.set(id, { space, at: now, state: 'reading' });
  return id;
}
export function settleGrab(id: string, result: Omit<Extract<GrabState, { state: 'done' }>, 'space' | 'at'> | Omit<Extract<GrabState, { state: 'failed' }>, 'space' | 'at'>, now = Date.now()) {
  const kept = store.kept.get(id);
  if (kept) store.kept.set(id, { ...result, space: kept.space, at: now } as Kept);
}
export function keptGrab(space: string, id: string, now = Date.now()) {
  const kept = store.kept.get(id);
  return kept && kept.space === space && now - kept.at <= KEEP_MS ? kept : undefined;
}

export function resetGrab() { store.queue = []; store.inflight.clear(); for (const wake of [...store.waiters]) wake(); store.waiters.clear(); store.seenAt = 0; store.kept.clear(); }

// ---------- read by the Asiko server itself (no connector) ----------

const SHOP_HOSTS = /(^|\.)(tokopedia\.com|tokopedia\.link|tiktok\.com|tiktokglobalshop\.com|tiktokshop\.com)$/i;
const AGENT = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Mobile Safari/537.36';
export const shopLink = (link: string) => { try { const url = new URL(link); return url.protocol === 'https:' && !url.username && !url.port && SHOP_HOSTS.test(url.hostname); } catch { return false; } };

async function readBody(response: Response, max: number) {
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    parts.push(value);
    size += value.byteLength;
    if (size > max) { await reader.cancel().catch(() => {}); return undefined; }
  }
  return Buffer.concat(parts);
}

// The shop page behind `link` (its redirects followed, on shop addresses only): { url, html } or undefined.
export async function fetchShopPage(link: string, fetcher: typeof fetch = fetch) {
  let next: URL | undefined = shopLink(link) ? new URL(link) : undefined;
  for (let hop = 0; hop < 6 && next; hop++) {
    const response = await fetcher(next.href, { redirect: 'manual', signal: AbortSignal.timeout(12_000), headers: { 'user-agent': AGENT, 'accept-language': 'id-ID,id;q=0.9' } }).catch(() => undefined);
    if (!response) return undefined;
    const location = response.headers.get('location');
    if (location) {
      await response.body?.cancel().catch(() => {});
      let moved: URL;
      try { moved = new URL(location, next); } catch { return undefined; }
      next = shopLink(moved.href) ? moved : undefined;
      continue;
    }
    if (!response.ok) { await response.body?.cancel().catch(() => {}); return undefined; }
    const html = await readBody(response, 3_000_000).catch(() => undefined);
    return { url: next.href, html: html?.toString('utf8') ?? '' };
  }
  return undefined;
}

export async function serverPhotos(page: GrabPage, fetcher: typeof fetch = fetch) {
  const photos: Buffer[] = [];
  for (const link of photoLinks(page).filter(photoAllowed).slice(0, GRAB_MAX_PHOTOS)) {
    const response = await fetcher(link, { redirect: 'manual', signal: AbortSignal.timeout(15_000), headers: { 'user-agent': AGENT, accept: 'image/webp,image/jpeg,image/png;q=0.9' } }).catch(() => undefined);
    if (!response?.ok) { await response?.body?.cancel().catch(() => {}); continue; }
    const bytes = await readBody(response, PHOTO_BYTES).catch(() => undefined);
    if (bytes) photos.push(bytes);
  }
  return usablePhotos(photos);
}

// ---------- tidying a description with Gemini (only when the page gave none) ----------

export const grabPrompt = (text: string) => `Ini teks dari halaman produk toko online (Tokopedia / TikTok Shop).
Salin NAMA PRODUK dan DESKRIPSI PRODUK yang ditulis penjual, persis seperti di halaman.
Aturan:
- Jangan menambah, menebak, atau mengarang fakta apa pun. Hanya salin kalimat yang ada di teks.
- Buang yang bukan deskripsi produk: menu situs, ulasan pembeli, produk lain, ongkir, promo toko, tombol.
- Bila tidak ada deskripsi, isi "description" dengan "".
Jawab hanya JSON: {"name": "...", "description": "..."}

TEKS HALAMAN:
${text.slice(0, 6000)}`;

// Gemini's answer is only used for what it copied: every line of its description must appear on the page.
export function grabAnswer(answer: unknown, pageText: string) {
  if (!answer || typeof answer !== 'object') return undefined;
  const { name, description } = answer as Record<string, unknown>;
  const flat = (text: string) => text.toLowerCase().replace(/\s+/g, ' ').trim();
  const page = flat(pageText);
  const lines = cleanDescription(description).split('\n').filter(line => line.trim());
  const copied = lines.filter(line => page.includes(flat(line)));
  return { name: cleanName(name), description: copied.join('\n').trim() };
}

// ---------- reading one link ----------

// The whole reading of `link`: a connector first, the server itself when there is none or it could not read the page,
// then Gemini for a description that is only text on the page. `gemini`: undefined when Gemini cannot be used.
export async function readProduct(link: string, { fetcher = fetch, gemini, lookupId }: {
  fetcher?: typeof fetch; gemini?: (prompt: string) => Promise<string>; lookupId?: (link: string) => Promise<string>;
} = {}): Promise<Omit<Extract<GrabState, { state: 'done' }>, 'space' | 'at'> | { state: 'failed'; code: string }> {
  let page: GrabPage | undefined, photos: Buffer[] = [], source: 'connector' | 'server' = 'connector', failure = '';
  if (grabAvailable()) {
    const answer = await requestGrab(link);
    if (answer.ok) { page = answer.page; photos = answer.photos; }
    else failure = answer.code;
  } else failure = 'no_connector';
  if (!page || !productFromGrab(page, link).name) {
    const fetched = await fetchShopPage(link, fetcher).catch(() => undefined);
    const fallback = fetched?.html ? pageFromHtml(fetched.html, fetched.url) : undefined;
    if (fallback && productFromGrab(fallback, link).name) {
      page = fallback; source = 'server';
      photos = await serverPhotos(fallback, fetcher).catch(() => []);
    }
  }
  if (!page) return { state: 'failed', code: failure === 'captcha' || failure === 'no_connector' ? failure : 'not_read' };
  const product = productFromGrab(page, link);
  if (gemini && product.description.length < 60 && (page.text?.length ?? 0) > 200) {
    try {
      const copied = grabAnswer(parseJsonLoose(await gemini(grabPrompt(page.text!))), page.text!);
      if (copied?.description && copied.description.length > product.description.length) product.description = copied.description;
      if (!product.name && copied?.name) product.name = copied.name;
    } catch { /* the owner writes the description */ }
  }
  if (!product.name) return { state: 'failed', code: 'not_product' };
  if (!product.shopId && lookupId) product.shopId = await lookupId(link).catch(() => '');
  return { state: 'done', product, photos, source, ...(failure && source === 'server' ? { connector: failure } : {}) };
}
