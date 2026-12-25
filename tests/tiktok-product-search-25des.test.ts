import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { PRODUCT_SEARCH_BOX, PRODUCT_UI_SNAPSHOT, PICK_PRODUCT, SELECTORS, attachProduct, findProductSearch, productSnapshotText } from '../connector/tiktok-poster.mjs';
import { upcomingMetaText } from '../src/lib/draft-status';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

// Minimal DOM fixture: just enough of the element API the in-page finders
// use, so old and new TikTok Studio product-dialog shapes can be replayed
// without a browser (and without any real TikTok session).
type Attrs = Record<string, string>;
class El {
  tagName: string; attrs: Attrs; className: string; innerText: string;
  placeholder: string; type: string; id: string; name: string; value = '';
  children: El[] = []; parentElement: El | null = null; htmlFor = '';
  disabled = false; readOnly = false; checked = false;
  constructor(tag: string, attrs: Attrs = {}, text = '') {
    this.tagName = tag.toUpperCase(); this.attrs = attrs; this.innerText = text;
    this.className = attrs.class ?? ''; this.placeholder = attrs.placeholder ?? '';
    this.type = attrs.type ?? (tag === 'input' ? 'text' : '');
    this.id = attrs.id ?? ''; this.name = attrs.name ?? ''; this.htmlFor = attrs.for ?? '';
  }
  add(...kids: El[]) { for (const kid of kids) { kid.parentElement = this; this.children.push(kid); } return this; }
  get textContent() { return this.innerText; }
  getAttribute(name: string) { return this.attrs[name] ?? null; }
  getBoundingClientRect() { return { left: 10, top: 20, width: 200, height: 36 }; }
  scrollIntoView() {}
  matches(selector: string): boolean {
    return selector.split(',').some(part => {
      part = part.trim();
      // Descendant combinator: last segment matches this element, earlier
      // segments must match ancestors in order (as a real DOM would).
      const segments = part.split(/\s+/);
      if (segments.length > 1) {
        if (!this.matches(segments[segments.length - 1])) return false;
        let node: El | null = this.parentElement;
        for (let i = segments.length - 2; i >= 0; i--) {
          while (node && !node.matches(segments[i])) node = node.parentElement;
          if (!node) return false;
          node = node.parentElement;
        }
        return true;
      }
      const tag = /^[a-z]+/i.exec(part)?.[0];
      if (tag && this.tagName !== tag.toUpperCase()) return false;
      for (const m of part.matchAll(/\[([\w-]+)(?:([*^$]?=)(?:"([^"]*)"|([^\]\s]+))( i)?)?\]/g)) {
        const value = m[1] === 'class' ? this.className : this.getAttribute(m[1]) ?? (m[1] === 'type' ? this.type : null);
        if (value == null) return false;
        if (!m[2]) continue;
        const wanted = m[3] ?? m[4];
        const hay = m[5] ? value.toLowerCase() : value; const needle = m[5] ? wanted.toLowerCase() : wanted;
        if (m[2] === '=' && hay !== needle) return false;
        if (m[2] === '*=' && !hay.includes(needle)) return false;
      }
      const cls = /\.([\w-]+)/.exec(part)?.[1];
      if (cls && !this.className.split(/\s+/).includes(cls)) return false;
      return true;
    });
  }
  closest(selector: string): El | null {
    let node: El | null = this;
    while (node) { if (node.matches(selector)) return node; node = node.parentElement; }
    return null;
  }
  querySelectorAll(selector: string): El[] {
    const out: El[] = [];
    const walk = (node: El) => { for (const kid of node.children) { if (kid.matches(selector)) out.push(kid); walk(kid); } };
    walk(this); return out;
  }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; }
}
function withDom(root: El, run: () => unknown) {
  const savedDoc = (globalThis as any).document; const savedStyle = (globalThis as any).getComputedStyle;
  (globalThis as any).document = {
    querySelectorAll: (sel: string) => root.querySelectorAll(sel),
    querySelector: (sel: string) => root.querySelector(sel),
  };
  (globalThis as any).getComputedStyle = () => ({ visibility: 'visible', display: 'block', opacity: '1' });
  try { return run(); } finally { (globalThis as any).document = savedDoc; (globalThis as any).getComputedStyle = savedStyle; }
}
const evalFinder = (root: El, source: string): any => withDom(root, () => (0, eval)(source)());

test('kolom cari produk ditemukan di UI lama dan UI baru TikTok (placeholder berubah)', () => {
  // UI lama: dialog + placeholder "Search products".
  const oldUi = new El('div').add(new El('div', { role: 'dialog' }, 'Add product links')
    .add(new El('input', { placeholder: 'Search products' })));
  assert.ok(evalFinder(oldUi, PRODUCT_SEARCH_BOX)?.x, 'UI lama');

  // UI baru: drawer tanpa role dialog, placeholder tanpa kata Search/Cari.
  const newUi = new El('div').add(new El('div', { class: 'drawer-panel' }, 'Tambahkan produk')
    .add(new El('input', { placeholder: 'Enter product name or ID' })));
  assert.ok(evalFinder(newUi, PRODUCT_SEARCH_BOX)?.x, 'placeholder Enter product name or ID');

  // UI baru: role searchbox + aria-label Indonesia, tanpa placeholder.
  const ariaUi = new El('div').add(new El('div', { role: 'dialog' }, 'Pilih produk')
    .add(new El('input', { role: 'searchbox', 'aria-label': 'Cari berdasarkan nama atau ID produk' })));
  assert.ok(evalFinder(ariaUi, PRODUCT_SEARCH_BOX)?.x, 'aria-label cari produk');

  // UI baru: label terlihat "Nama produk", input polos di panel produk.
  const labelUi = new El('div').add(new El('div', { class: 'side-panel' }, 'Produk etalase')
    .add(new El('label', { for: 'q' }, 'Nama produk'), new El('input', { id: 'q' })));
  assert.ok(evalFinder(labelUi, PRODUCT_SEARCH_BOX)?.x, 'label nama produk');

  // Kolom caption/jadwal tidak boleh ketukar jadi kolom cari produk.
  const formUi = new El('div').add(
    new El('div', { 'data-e2e': 'caption_container' }).add(new El('div', { contenteditable: 'true', 'aria-label': 'Caption' })),
    new El('input', { placeholder: 'Search hashtags' }),
    new El('input', { placeholder: 'YYYY-MM-DD', 'aria-label': 'Schedule date' }));
  assert.equal(evalFinder(formUi, PRODUCT_SEARCH_BOX), null, 'bukan kolom caption/jadwal');

  // Selector berlapis ikut menyebut varian baru, bukan cuma Search/Cari.
  const specs = JSON.stringify(SELECTORS.productSearch);
  assert.match(specs, /product name or ID|nama atau ID|searchbox|aria-label/);
});

test('snapshot diagnosis UI aman: tombol/kolom terlihat, tanpa nilai ketikan', () => {
  const ui = new El('div').add(new El('div', { role: 'dialog' }, 'Tambahkan produk')
    .add(new El('input', { placeholder: 'Ketik di sini' }),
      new El('button', {}, 'Berikutnya'), new El('button', {}, 'Batal')));
  (ui.children[0].children[0] as El).value = 'rahasia-ketikan';
  const snap = evalFinder(ui, PRODUCT_UI_SNAPSHOT) as any;
  assert.ok(snap.buttons.includes('Berikutnya'));
  assert.ok(JSON.stringify(snap).includes('Ketik di sini'));
  assert.ok(!JSON.stringify(snap).includes('rahasia-ketikan'), 'nilai input tidak ikut');
  const text = productSnapshotText(snap);
  assert.match(text, /tampilan terlihat/);
  assert.ok(!/rahasia/.test(text));
});

test('produk dipilih juga dari kartu checkbox / tombol Tambah per produk, produk salah tetap ditolak', () => {
  const card = (name: string, control: El) => new El('div', { role: 'dialog' }, 'Tambahkan produk')
    .add(new El('div', { class: 'product-card' }, name).add(new El('img'), control));
  const pick = (root: El, id: string, name: string, byId: boolean) =>
    withDom(root, () => (0, eval)(PICK_PRODUCT)(id, name, byId)) as any;

  const checkbox = card('Mukena Safwah Rayon Premium Rp120.000', new El('input', { type: 'checkbox' }));
  assert.ok(pick(checkbox, '', 'Mukena Safwah Rayon Premium', false)?.x, 'kartu checkbox');
  const addButton = card('Mukena Safwah Rayon Premium Rp120.000', new El('button', {}, 'Tambah'));
  const hit = pick(addButton, '', 'Mukena Safwah Rayon Premium', false);
  assert.ok(hit?.x && hit.kind === 'add', 'tombol Tambah per produk');
  const wrong = card('Gamis Rayon Polos Hitam Rp89.000', new El('button', {}, 'Tambah'));
  assert.equal(pick(wrong, '', 'Mukena Safwah Rayon Premium', false)?.x, undefined, 'produk lain tidak diambil');
});

test('findProductSearch: selector gagal, finder halaman menemukan; tidak dikenali = detail snapshot', async () => {
  const clock = { t: 0 };
  const base = {
    rand: () => 0.5, now: () => clock.t, sleep: async (ms: number) => { clock.t += ms; },
    find: async () => null, clickAt: async () => {}, press: async () => {}, selectAll: async () => {},
    typeChar: async () => {}, insertText: async () => {},
  };
  const found = await findProductSearch({ ...base,
    evaluate: async (expr: string) => expr.startsWith(PRODUCT_SEARCH_BOX) ? { x: 1, y: 2, w: 3, h: 4, via: 'placeholder' } : null });
  assert.equal(found.x, 1);
  await assert.rejects(findProductSearch({ ...base, evaluate: async (expr: string) =>
      expr.startsWith(PRODUCT_UI_SNAPSHOT) ? { buttons: ['Berikutnya'], inputs: ['kolom "Ketik di sini"'], headings: ['Tambahkan produk'] } : null },
    { timeoutMs: 2000 }),
    (error: any) => error.code === 'ui_changed_product_search' && error.retry
      && /tampilan terlihat/.test(error.detail) && /Ketik di sini/.test(error.detail));
});

test('attachProduct berhenti sebelum Post bila kolom cari tidak dikenali (tidak posting tanpa keranjang kuning)', async () => {
  const clock = { t: 0 }; const clicks: string[] = [];
  const page = {
    rand: () => 0.5, now: () => clock.t, sleep: async (ms: number) => { clock.t += ms; },
    find: async (specs: unknown) => specs === SELECTORS.addLink ? { x: 1, y: 1, w: 10, h: 10, text: 'Add', disabled: false } : null,
    evaluate: async (expr: string) => expr.startsWith(PRODUCT_UI_SNAPSHOT)
      ? { buttons: ['Simpan'], inputs: [], headings: [] } : null,
    clickAt: async () => { clicks.push('click'); }, press: async () => {}, selectAll: async () => {},
    typeChar: async () => {}, insertText: async () => {},
  };
  await assert.rejects(attachProduct(page, { id: '1729753104495117938', name: 'Mukena' }),
    (error: any) => error.code === 'ui_changed_product_search');
  // Panel yang tidak pernah membuka kolom cari dibuka ulang terbatas
  // (maks 3x Add link, 2026-12-25), lalu berhenti: tidak lanjut posting.
  assert.ok(clicks.length >= 1 && clicks.length <= 3, 'hanya klik Add link terbatas, tidak lanjut posting');
});

test('label Akan tayang jujur: azka minimal 15 detik, video lama tidak dilabeli azka', () => {
  assert.match(upcomingMetaText({ briefDuration: '10', azkaMode: true, renderMachine: 'azka' }), /15 detik · 720p azka/);
  assert.match(upcomingMetaText({ briefDuration: '10', azkaMode: true, renderMachine: null }), /azka/);
  assert.ok(!/10 detik · 720p azka/.test(upcomingMetaText({ briefDuration: '10', azkaMode: true, renderMachine: 'azka' })));
  // Video lama hasil Flow (terlindungi): durasi/resolusi aslinya, bukan azka.
  assert.equal(upcomingMetaText({ briefDuration: '10', resolution: '360p', azkaMode: true, renderMachine: 'VM-18-187-ubuntu' }),
    '10 detik · 360p');
  assert.equal(upcomingMetaText({ briefDuration: '10', resolution: '360p', azkaMode: true, renderMachine: null, existingVideo: true }), '10 detik · 360p');
  assert.equal(upcomingMetaText({ briefDuration: '15', resolution: '720p', azkaMode: false, renderMachine: null }),
    '15 detik · 720p');
  // QC deliver tetap menolak final azka di bawah 15 detik.
  assert.match(read('src/lib/connector-deliver.ts'), /azka_duration_below_15/);
  assert.match(read('src/components/workspace.tsx'), /upcomingMetaText/);
});
