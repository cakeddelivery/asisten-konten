// "Tambah dari link" (see src/lib/product-grab.ts): the owner pasted a TikTok Shop / Tokopedia product link in the
// dashboard; this connector opens it in a BACKGROUND tab of its Chrome window (the tab in front, e.g. Flow during a
// render, stays in front), reads the product's name, the seller's description, its price and photos, closes the tab
// and sends what it found to the Asiko server. Nothing is clicked or typed on the page. Only shop links are opened,
// and photos are only downloaded from the shops' own image servers.

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
export const SHOP_HOSTS = /(^|\.)(tokopedia\.com|tokopedia\.link|tiktok\.com|tiktokglobalshop\.com|tiktokshop\.com)$/i;
// The same list as PHOTO_HOSTS in src/lib/product-grab.ts.
export const PHOTO_HOSTS = /(^|\.)(tokopedia\.net|tokopedia-static\.net|ibyteimg\.com|byteimg\.com|tiktokcdn\.com|tiktokcdn-us\.com|tiktokcdn-eu\.com|ttcdn-us\.com)$/i;
const AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MAX_PHOTOS = 8;
const PHOTO_BYTES = 3_000_000;

const urlOf = value => { try { return new URL(value); } catch { return undefined; } };
export const shopLink = value => { const url = urlOf(String(value ?? "").trim()); return !!url && url.protocol === "https:" && !url.username && !url.port && SHOP_HOSTS.test(url.hostname); };
export const photoAllowed = value => { const url = urlOf(value); return !!url && url.protocol === "https:" && !url.username && !url.port && PHOTO_HOSTS.test(url.hostname); };

// The page, read where it is shown. Returns its share tags, structured data (JSON-LD), the name/description/price the
// page shows, product IDs it names, the photos at the top of the page (the product's gallery) and its text.
export const GRAB = `(() => {
  const text = e => ((e && (e.innerText || e.textContent)) || '').replace(/[ \\t]+/g, ' ').trim();
  const meta = {};
  for (const m of document.querySelectorAll('meta[content]')) {
    const key = (m.getAttribute('property') || m.getAttribute('name') || m.getAttribute('itemprop') || '').toLowerCase();
    if (key && !(key in meta)) meta[key] = m.getAttribute('content');
  }
  const jsonLd = [];
  for (const s of document.querySelectorAll('script[type="application/ld+json"]')) { try { jsonLd.push(JSON.parse(s.textContent)); } catch {} }
  const pick = selectors => { for (const s of selectors) { for (const e of document.querySelectorAll(s)) { const t = text(e); if (t) return t; } } return ''; };
  const name = pick(['[data-testid="lblPDPDetailProductName"]', 'h1']);
  let description = pick(['[data-testid="lblPDPDescriptionProduk"]', '[data-testid="pdpProductDescription"]']);
  // The block under a "Deskripsi" / "Description" heading.
  if (!description) {
    const heads = [...document.querySelectorAll('h1,h2,h3,h4,h5,div,span,p,strong')]
      .filter(e => e.children.length === 0 && /^(deskripsi( produk)?|description|product description|detail produk|product details|rincian produk)$/i.test(text(e)));
    for (const head of heads) {
      let box = head.parentElement;
      for (let i = 0; i < 4 && box && text(box).length < text(head).length + 40; i++) box = box.parentElement;
      const body = box ? text(box).replace(text(head), '').trim() : '';
      if (body.length > 40) { description = body; break; }
    }
  }
  if (!description) description = pick(['[data-e2e*="description" i]', '[class*="description" i]']);
  const price = pick(['[data-testid="lblPDPDetailProductPrice"]', '[data-e2e*="price" i]', '[class*="price" i]']);
  const html = document.documentElement.innerHTML.replace(/\\\\u002F/gi, '/').replace(/\\\\\\//g, '/');
  const counts = new Map();
  for (const m of html.matchAll(/(?:"product_?id"\\s*:\\s*"?|product_?id=|\\/product\\/)(17\\d{15,20})/gi)) counts.set(m[1], (counts.get(m[1]) || 0) + 1);
  const ids = [location.href, ...[...counts].sort((a, b) => b[1] - a[1]).map(x => x[0])].slice(0, 4);
  const top = innerHeight * 1.6;
  const images = [];
  // Pictures over the page (a verification puzzle, a fixed header) are not the product's: anything inside an element
  // that stays fixed on the screen, or that names a captcha, is left out.
  const overlay = img => { for (let e = img.parentElement; e && e !== document.body; e = e.parentElement) {
    if (/captcha|verify|secsdk/i.test((e.id || '') + ' ' + (typeof e.className === 'string' ? e.className : ''))) return true;
    if (getComputedStyle(e).position === 'fixed') return true; } return false; };
  for (const img of document.querySelectorAll('img')) {
    const r = img.getBoundingClientRect(), src = img.currentSrc || img.src || img.getAttribute('data-src') || '';
    const ratio = r.width / Math.max(1, r.height);
    if (/^https:/.test(src) && !/captcha|verify/i.test(src) && r.top + scrollY < top && r.width >= 56 && r.height >= 56 && ratio > 0.5 && ratio < 2 && !images.includes(src) && !overlay(img)) images.push(src);
  }
  const body = (document.body && document.body.innerText) || '';
  const lower = body.toLowerCase();
  // A verification (puzzle) shown INSTEAD of the product: what gave it away, or ''.
  const box = document.querySelector('#captcha-verify-container, .captcha_verify_container, #captcha_container, [class*="captcha-verify" i]');
  const words = /drag the slider|verify to continue|geser slider|geser untuk menyelesaikan|verifikasi untuk melanjutkan|selesaikan teka-teki|i'm not a robot|saya bukan robot/.exec(lower);
  const captcha = box ? 'elemen ' + (box.id || box.className || box.tagName).toString().slice(0, 40) : words ? 'teks "' + words[0] + '"' : '';
  return { url: location.href, ready: document.readyState, meta, jsonLd, dom: { name, description, price }, ids, images: images.slice(0, 30), text: body.slice(0, 6000), captcha };
})()`;

// A page is read when it names its product and shows a photo (or after the time is up, as far as it got).
export const readable = page => !!page && (page.jsonLd?.length || page.dom?.name || page.meta?.["og:title"]) && (page.images?.length || page.meta?.["og:image"]);

// Tokopedia's and TikTok's image servers serve the same photo in several sizes: one key per photo, the larger asked.
export function photoKey(link) {
  const url = urlOf(link);
  if (!url) return link;
  if (/tokopedia\.net$/i.test(url.hostname)) return url.hostname + url.pathname.replace(/^\/img\/cache\/[^/]+\//, "/");
  return url.hostname + url.pathname.split("~")[0];
}
export function largerPhoto(link) {
  const url = urlOf(link);
  if (url && /tokopedia\.net$/i.test(url.hostname) && /^\/img\/cache\/\d+(-square)?\//.test(url.pathname)) {
    url.pathname = url.pathname.replace(/^\/img\/cache\/\d+(-square)?\//, "/img/cache/700/");
    return url.href;
  }
  return link;
}
// The product's photos in order: structured data and share image first, then the page's gallery; one per photo.
// (downloadPhotos asks each in its larger size.)
export function photoCandidates(page) {
  const list = [];
  const add = value => {
    for (const item of [value].flat()) {
      const link = typeof item === "string" ? item : item && typeof item === "object" ? item.url ?? item.contentUrl : undefined;
      if (typeof link === "string" && photoAllowed(link) && !/captcha|verify/i.test(link)) list.push(link);
    }
  };
  const products = [];
  const visit = (item, depth) => {
    if (!item || typeof item !== "object" || depth > 4) return;
    if (Array.isArray(item)) { for (const inner of item) visit(inner, depth + 1); return; }
    const type = item["@type"];
    if (type === "Product" || (Array.isArray(type) && type.includes("Product"))) products.push(item);
    if (item["@graph"]) visit(item["@graph"], depth + 1);
  };
  visit(page?.jsonLd ?? [], 0);
  add(products[0]?.image);
  add(page?.meta?.["og:image"]);
  add(page?.images ?? []);
  const seen = new Set();
  return list.filter(link => { const key = photoKey(link); if (seen.has(key)) return false; seen.add(key); return true; });
}

const isImage = bytes => bytes.length > 12 && (
  (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47)
  || (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
  || (bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP"));

export async function downloadPhoto(link, { referer, fetchImpl = fetch } = {}) {
  if (!photoAllowed(link)) return undefined;
  const response = await fetchImpl(link, { headers: { "user-agent": AGENT, accept: "image/webp,image/jpeg,image/png;q=0.9", ...(referer ? { referer } : {}) },
    redirect: "follow", signal: AbortSignal.timeout(20_000) }).catch(() => undefined);
  if (!response?.ok || (response.url && !photoAllowed(response.url))) { await response?.body?.cancel().catch(() => {}); return undefined; }
  if (Number(response.headers.get("content-length") ?? 0) > PHOTO_BYTES) { await response.body?.cancel().catch(() => {}); return undefined; }
  const bytes = Buffer.from(await response.arrayBuffer().catch(() => new ArrayBuffer(0)));
  return bytes.length >= 8000 && bytes.length <= PHOTO_BYTES && isImage(bytes) ? bytes : undefined;
}

export async function downloadPhotos(page, { fetchImpl = fetch, max = MAX_PHOTOS } = {}) {
  const referer = urlOf(page?.url)?.origin + "/";
  const photos = [];
  for (const link of photoCandidates(page).slice(0, max + 6)) {
    if (photos.length >= max) break;
    // The larger size first; the address as the page had it when that size is not there.
    const larger = largerPhoto(link);
    const bytes = await downloadPhoto(larger, { referer, fetchImpl }) ?? (larger !== link ? await downloadPhoto(link, { referer, fetchImpl }) : undefined);
    if (bytes && !photos.some(old => old.equals(bytes))) photos.push(bytes);
  }
  return photos;
}

// ---------- Chrome ----------

async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { try { ws.close(); } catch {} reject(new Error("cdp_unreachable")); }, 10_000);
    ws.onopen = () => { clearTimeout(timer); resolve(); };
    ws.onerror = () => { clearTimeout(timer); reject(new Error("cdp_unreachable")); };
  });
  let next = 1;
  const call = (method, params = {}, timeoutMs = 30_000) => new Promise((ok, fail) => {
    const id = next++;
    const timer = setTimeout(() => { ws.removeEventListener("message", onMessage); fail(new Error("cdp_timeout " + method)); }, timeoutMs);
    function onMessage(event) {
      const message = JSON.parse(event.data);
      if (message.id !== id) return;
      clearTimeout(timer); ws.removeEventListener("message", onMessage);
      message.error ? fail(new Error(message.error.message)) : ok(message.result);
    }
    ws.addEventListener("message", onMessage);
    ws.send(JSON.stringify({ id, method, params }));
  });
  return { call, close: () => { try { ws.close(); } catch {} } };
}
const devtools = (port, path) => fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(5000) });

// Opens `link` in a background tab of the window on `port`, reads it and closes the tab: { ok, page } or { ok:false, code }.
// A page that asked for a verification is left open (in the background), so the owner can solve it in Layar
// connector (its tab shows above the screen there); it is closed when the next link is read.
let held = null;
const named = page => !!(page && (page.jsonLd?.length || page.dom?.name || page.meta?.["og:title"]));
export async function readProductPage(port, link, { waitMs = 35_000 } = {}) {
  if (!shopLink(link)) return { ok: false, code: "not_shop_link" };
  const version = await devtools(port, "/json/version").then(r => r.json()).catch(() => null);
  if (!version?.webSocketDebuggerUrl) return { ok: false, code: "chrome_unreachable" };
  const browser = await connect(version.webSocketDebuggerUrl).catch(() => null);
  if (!browser) return { ok: false, code: "chrome_unreachable" };
  if (held) { await browser.call("Target.closeTarget", { targetId: held }).catch(() => {}); held = null; }
  let targetId, tab, keep = false;
  try {
    ({ targetId } = await browser.call("Target.createTarget", { url: "about:blank", background: true }));
    tab = await connect(`ws://127.0.0.1:${port}/devtools/page/${targetId}`);
    await tab.call("Runtime.enable");
    await tab.call("Page.navigate", { url: link });
    const evaluate = async () => {
      const { result } = await tab.call("Runtime.evaluate", { expression: GRAB, returnByValue: true }, 15_000);
      return result?.value;
    };
    const until = Date.now() + waitMs;
    let page = null, settled = 0, captcha = "";
    while (Date.now() < until) {
      await sleep(2000);
      page = await evaluate().catch(() => page);
      if (!page) continue;
      // A puzzle can show for a moment while the page checks the browser; it only counts while no product shows.
      captcha = page.captcha && !named(page) ? page.captcha : "";
      if (/^chrome-error:/.test(page.url)) return { ok: false, code: "page_error" };
      if (!shopLink(page.url) && !/^about:/.test(page.url)) return { ok: false, code: "not_shop_link" };
      // Read once more after the page looked complete, for the gallery that loads after the name.
      if (readable(page) && page.ready === "complete" && ++settled >= 2) break;
    }
    if (captcha) { keep = true; held = targetId; return { ok: false, code: "captcha", detail: captcha }; }
    // A product without photos is still worth filling in: the owner adds the photos.
    if (!named(page)) return { ok: false, code: "not_product" };
    return { ok: true, page };
  } catch (error) {
    return { ok: false, code: "page_error", detail: String(error?.message ?? error).slice(0, 80) };
  } finally {
    tab?.close();
    if (targetId && !keep) await browser.call("Target.closeTarget", { targetId }).catch(() => {});
    browser.close();
  }
}

// ---------- the loop ----------

// Waits on the Asiko server for links to read. `window()`: the CDP port of a Chrome window to read them in.
export function createProductGrab({ server, auth, window, log = () => {}, fetchImpl = fetch, read = readProductPage, photos = downloadPhotos }) {
  let running = false;
  const call = (path, init = {}) => fetchImpl(server().replace(/\/$/, "") + path, {
    ...init, headers: { "content-type": "application/json", authorization: auth() }, redirect: "error" });
  async function handle(request) {
    const port = window();
    let answer;
    if (typeof port !== "number") answer = { ok: false, code: "no_window" };
    else {
      log("Membaca produk dari tautan…");
      const read1 = await read(port, request.link).catch(error => ({ ok: false, code: "page_error", detail: String(error?.message ?? error).slice(0, 80) }));
      if (read1.ok) {
        const found = await photos(read1.page).catch(() => []);
        const { images, ...page } = read1.page;
        answer = { ok: true, page, photos: found.map(bytes => bytes.toString("base64")) };
        log(`Produk terbaca: ${String(page.dom?.name || page.meta?.["og:title"] || "").slice(0, 60)} (${found.length} foto).`);
      } else {
        answer = { ok: false, code: read1.code };
        log("Produk dari tautan tidak terbaca: " + read1.code + (read1.detail ? ` (${read1.detail})` : "") + (read1.code === "captcha" ? ". Tab-nya dibiarkan terbuka: selesaikan di Layar connector." : ""));
      }
    }
    await call("/api/connector/grab", { method: "POST", body: JSON.stringify({ id: request.id, ...answer }), signal: AbortSignal.timeout(120_000) }).catch(() => {});
  }
  async function loop() {
    while (running) {
      if (!server()) { await sleep(30_000); continue; }
      const answer = await call("/api/connector/grab", { signal: AbortSignal.timeout(40_000) })
        .then(r => r.ok ? r.json() : r.status === 404 ? { gone: true } : null).catch(() => null);
      // An Asiko server without this feature yet: ask again much later.
      if (answer?.gone) { await sleep(10 * 60_000); continue; }
      if (!answer) { await sleep(15_000); continue; }
      if (answer.request) await handle(answer.request).catch(() => {});
    }
  }
  return { start() { if (running) return false; running = true; void loop(); return true; }, stop() { running = false; } };
}
