import assert from 'node:assert/strict';
import test from 'node:test';
// @ts-ignore connector is plain mjs
import { PRODUCT_SEARCH_BOX, SELECTORS, attachProduct } from '../connector/tiktok-poster.mjs';
// @ts-ignore connector is plain mjs
import { createWorker, isPosting } from '../connector/connector-worker.mjs';
import { azkaStatusView } from '../src/lib/azka-status-view';
import { queueLabel } from '../src/lib/draft-status';
// @ts-ignore helper ditambahkan bersama perbaikan snapshot terbaca
import { safePostDetail } from '../src/lib/production-scheduler';

// Fixture DOM minimal (pola tiktok-product-search-25des): cukup API elemen
// yang dipakai finder di halaman, tanpa browser/sesi TikTok asli.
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
function evalFinder(root: El, source: string): any {
  const savedDoc = (globalThis as any).document; const savedStyle = (globalThis as any).getComputedStyle;
  (globalThis as any).document = {
    querySelectorAll: (sel: string) => root.querySelectorAll(sel),
    querySelector: (sel: string) => root.querySelector(sel),
  };
  (globalThis as any).getComputedStyle = () => ({ visibility: 'visible', display: 'block', opacity: '1' });
  try { return (0, eval)(source)(); }
  finally { (globalThis as any).document = savedDoc; (globalThis as any).getComputedStyle = savedStyle; }
}

test('panel sheet placeholder generik: satu-satunya kolom teks di panel terbuka = kolom cari produk', () => {
  // Drawer/sheet tanpa role dialog, tanpa kata produk/search di mana pun:
  // konteksnya hanya "panel terbuka sesudah klik tambah produk".
  const sheet = new El('div').add(new El('div', { class: 'TUXSheet-content' }, 'Pilih dari etalase')
    .add(new El('input', { placeholder: 'Ketik di sini' }), new El('button', {}, 'Berikutnya')));
  assert.ok(evalFinder(sheet, PRODUCT_SEARCH_BOX)?.x, 'kolom generik satu-satunya di sheet dikenali');

  const ketikMencari = new El('div').add(new El('div', { class: 'side-sheet' }, 'Etalase')
    .add(new El('input', { placeholder: 'Ketik untuk mencari' })));
  assert.ok(evalFinder(ketikMencari, PRODUCT_SEARCH_BOX)?.x, 'placeholder Ketik untuk mencari di sheet');

  // Caption/jadwal di panel yang sama tetap ditolak; kolom generik menang.
  const mixed = new El('div').add(new El('div', { class: 'TUXSheet-content' }, 'Etalase')
    .add(new El('input', { placeholder: 'Ketik di sini' }),
      new El('input', { placeholder: 'YYYY-MM-DD', 'aria-label': 'Schedule date' }),
      new El('div', { contenteditable: 'true', 'aria-label': 'Caption' })));
  const hit = evalFinder(mixed, PRODUCT_SEARCH_BOX);
  assert.ok(hit?.x && /Ketik di sini/.test(hit.via), 'bukan kolom jadwal/caption');

  // Tanpa panel terbuka, kolom generik di form biasa BUKAN kolom produk.
  const form = new El('div').add(new El('div', { class: 'form-item' }, 'Judul')
    .add(new El('input', { placeholder: 'Ketik di sini' })));
  assert.equal(evalFinder(form, PRODUCT_SEARCH_BOX), null, 'form biasa tidak diambil');
});

test('dua kolom generik sama meyakinkan di panel: ambigu, berhenti aman', () => {
  const sheet = new El('div').add(new El('div', { class: 'TUXSheet-content' }, 'Etalase')
    .add(new El('input', { placeholder: 'Ketik di sini' }),
      new El('input', { placeholder: 'Tulis di sini' })));
  const hit = evalFinder(sheet, PRODUCT_SEARCH_BOX);
  assert.equal(hit?.ambiguous, true, 'ambigu dilaporkan, bukan ditebak');
  assert.equal(hit?.x, undefined);
});

// Mesin keadaan panel produk: klik dikenali dari koordinat y.
function panelPage(scenario: 'entry-opens-search' | 'unsaved-dialog' | 'next-closes-then-reopen') {
  const clock = { t: 0 };
  const clicks: number[] = [];
  let searchOpen = false; let unsaved = false; let nextClosedOnce = false;
  const box = (y: number, text = '') => ({ x: 1, y, w: 10, h: 10, text, disabled: false });
  const page = {
    rand: () => 0.5, now: () => clock.t, sleep: async (ms: number) => { clock.t += ms; },
    find: async (specs: unknown) => {
      if (specs === SELECTORS.addLink) return box(1, 'Add');
      if (specs === SELECTORS.productEntry) return searchOpen ? null : box(2, 'Products');
      if (specs === SELECTORS.next) return box(3, 'Next');
      if ((SELECTORS as any).continueEditing && specs === (SELECTORS as any).continueEditing)
        return unsaved ? box(4, 'Continue') : null;
      if (specs === SELECTORS.discardDraft) return unsaved ? box(99, 'Discard') : null;
      if (specs === SELECTORS.productSearch) return searchOpen ? box(5) : null;
      return null;
    },
    evaluate: async (expr: string) => {
      if (expr.startsWith(PRODUCT_SEARCH_BOX))
        return searchOpen ? { ...box(5), via: 'Ketik di sini', score: 80, spec: null } : null;
      if (expr.includes('activeElement')) return { focused: true, ok: true, length: 19 };
      if (expr.includes('byId')) return { rows: 1, kind: 'add', ...box(6) };
      if (expr.includes('anchor_container'))
        return clicks.includes(6)
          ? { dialog: false, text: 'add link mukena', images: 1, named: true }
          : { dialog: searchOpen, text: 'add link add', images: 0, named: false };
      return null;
    },
    clickAt: async (_x: number, y: number) => {
      clicks.push(y);
      if (y === 1 && scenario === 'unsaved-dialog') unsaved = true; // dialog belum tersimpan menghalangi panel
      if (y === 2 && scenario === 'entry-opens-search') searchOpen = true; // entry langsung membuka cari produk
      if (y === 2 && scenario === 'next-closes-then-reopen' && nextClosedOnce) searchOpen = true;
      if (y === 3) { searchOpen = false; nextClosedOnce = true; } // Next menutup panel
      if (y === 4) { unsaved = false; searchOpen = true; } // Continue editing: tetap di video job ini
    },
    press: async () => {}, selectAll: async () => {}, typeChar: async () => {}, insertText: async () => {},
  };
  return { page, clicks };
}

test('entry membuka cari produk langsung: Next tidak diklik (Next menutup panel)', async () => {
  const { page, clicks } = panelPage('entry-opens-search');
  await attachProduct(page, { id: '1729753104495117938', name: 'Mukena Safwah' });
  assert.ok(!clicks.includes(3), 'Next tidak diklik sesudah kolom cari terlihat');
  assert.ok(clicks.includes(6), 'produk dipilih, keranjang kuning terpasang');
});

test('dialog belum tersimpan menghalangi panel: Continue editing, jangan Discard video job ini', async () => {
  const { page, clicks } = panelPage('unsaved-dialog');
  await attachProduct(page, { id: '1729753104495117938', name: 'Mukena Safwah' });
  assert.ok(clicks.includes(4), 'Continue editing diklik');
  assert.ok(!clicks.includes(99), 'Discard tidak pernah diklik di tengah posting');
  assert.ok(clicks.includes(6), 'produk tetap terpasang sesudah dialog lewat');
});

test('Next menutup panel: panel dibuka ulang, bukan berhenti', async () => {
  const { page, clicks } = panelPage('next-closes-then-reopen');
  await attachProduct(page, { id: '1729753104495117938', name: 'Mukena Safwah' });
  assert.ok(clicks.filter(y => y === 1).length >= 2, 'Add link diklik lagi untuk membuka panel');
  assert.ok(clicks.includes(6), 'produk terpasang sesudah panel dibuka ulang');
});

test('snapshot diagnosis terbaca panel: detail aman diteruskan, email/ID panjang tersamar', () => {
  const detail = 'tahap product_search: tampilan terlihat — judul: Etalase; tombol: Berikutnya, Batal; '
    + 'kolom: kolom "Ketik di sini"; hubungi owner@example.com 1729753104495117938';
  const safe = safePostDetail('ui_changed_product_search', detail);
  assert.ok(safe && /tampilan terlihat/.test(safe) && /Ketik di sini/.test(safe), 'snapshot diteruskan ke panel');
  assert.ok(!/owner@example\.com|1729753104495117938/.test(safe!), 'email/ID panjang tersamar');
  assert.equal(safePostDetail('ui_changed_product_search', 'tahap product_search'), 'tahap product_search');
  assert.equal(safePostDetail('browser_post_failed', 'rahasia bebas cookie=abc'), null,
    'detail bebas di luar pola aman tidak diteruskan');

  const label = queueLabel({ draftId: 'd', scheduledAt: new Date().toISOString(), state: 'post_failed',
    reason: 'ui_changed_product_search', detail: safe ?? undefined }, 'ok');
  assert.match(label!.text, /kolom cari produk/);
  assert.match(label!.text, /tampilan terlihat/);

  const view = azkaStatusView({
    azka: { enabled: true, healthy: true, detail: '', todayScenes: 1, updatedAt: Date.now() },
    machines: [{ machine: 'VM-18-187-ubuntu', fresh: true, busy: true }],
    queue: [{ scheduledAt: new Date(Date.now() + 3600_000).toISOString(), state: 'ready',
      reason: 'ui_changed_product_search', detail: safe ?? undefined, title: 'Mukena' } as any],
  });
  assert.match(view.waitingLine ?? '', /keranjang kuning/i);
  assert.match(view.waitingLine ?? '', /tampilan terlihat/);
  assert.ok(!/owner@example/.test(view.waitingLine ?? ''));
});

test('posting berjalan: laporan mesin tetap segar dan flag posting naik sejak claim', async t => {
  const actions: string[] = [];
  let postingAtClaim: boolean | null = null;
  t.mock.method(globalThis, 'fetch', (async (input: any, init?: any) => {
    const url = String(input);
    if (url.includes('/api/connector/post-video'))
      return new Response(Buffer.from('video'), { status: 200 });
    const body = JSON.parse(init?.body ?? '{}');
    actions.push(body.action);
    if (body.action === 'claim_post') {
      postingAtClaim = isPosting();
      return Response.json({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', username: 'diana.livina',
        caption: 'Mukena', leaseToken: 'lease-token-123456' });
    }
    return Response.json({ ok: true });
  }) as unknown as typeof fetch);
  const worker = createWorker({
    heartbeatMs: 20,
    postAccounts: () => ['diana.livina'],
    postVideo: async () => { await new Promise(resolve => setTimeout(resolve, 110)); return { scheduled: true }; },
    report: () => ({ machine: 'VM-18-187-ubuntu', worker: { posting: isPosting() } }),
    canClaim: () => false,
  });
  worker.configure('https://asko.example', 'test-password');
  const outcome = await worker.tick();
  assert.equal(outcome.outcome, 'posted');
  assert.equal(postingAtClaim, true,
    'flag posting naik sebelum claim: restart update tidak bisa menyela claim yang sedang jalan');
  const reports = actions.filter(action => action === 'report').length;
  assert.ok(reports >= 3, `report mesin berlanjut selama posting (dapat ${reports}), bukan hanya di awal tick`);
  assert.ok(actions.includes('heartbeat_post'), 'lease posting tetap diperpanjang');
});
