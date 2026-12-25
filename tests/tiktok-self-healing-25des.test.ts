import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-ignore connector is plain mjs
import { PRODUCT_SEARCH_BOX, SELECTORS, attachProduct, findProductSearch } from '../connector/tiktok-poster.mjs';

// Kandidat ambigu: dua kolom sama-sama meyakinkan -> berhenti aman,
// tidak klik sembarangan, diagnosis tersimpan di detail error.
test('kandidat kolom cari ambigu: berhenti aman tanpa klik', async () => {
  const clock = { t: 0 }; let clicks = 0;
  const page = {
    rand: () => 0.5, now: () => clock.t, sleep: async (ms: number) => { clock.t += ms; },
    find: async (specs: unknown) => specs === SELECTORS.addLink
      ? { x: 1, y: 1, w: 10, h: 10, text: 'Add', disabled: false } : null,
    evaluate: async (expr: string) => expr.startsWith(PRODUCT_SEARCH_BOX)
      ? { ambiguous: true, score: 95, runnerUp: 95, via: 'Enter product name or ID', runnerVia: 'Nama produk' }
      : { buttons: ['Berikutnya'], inputs: ['kolom "Enter product name or ID"'], headings: ['Tambahkan produk'] },
    clickAt: async () => { clicks++; }, press: async () => {}, selectAll: async () => {},
    typeChar: async () => {}, insertText: async () => {},
  };
  await assert.rejects(attachProduct(page, { id: '1729753104495117938', name: 'Mukena' }),
    (error: any) => error.code === 'ui_changed_product_search' && /ambigu/.test(error.detail)
      && /tampilan terlihat/.test(error.detail));
  assert.equal(clicks, 1, 'hanya klik Add link; kandidat ambigu tidak diklik');
});

// Belajar: kolom ditemukan lewat pemindaian konteks, lalu verifikasi
// berurutan terisi -> hasil muncul -> terpasang; hanya sesudah itu
// selector terpelajari dikembalikan untuk disimpan ke server.
test('belajar tampilan baru: selector hanya disimpan sesudah terverifikasi terpasang', async () => {
  const clock = { t: 0 };
  const spec = { xpath: "//input[@placeholder='Enter product name or ID']" };
  let attached = false;
  const page = {
    rand: () => 0.5, now: () => clock.t, sleep: async (ms: number) => { clock.t += ms; },
    find: async (specs: unknown) => specs === SELECTORS.addLink
      ? { x: 1, y: 1, w: 10, h: 10, text: 'Add', disabled: false }
      : specs === SELECTORS.productChip && attached ? { x: 1, y: 1, w: 10, h: 10, text: 'Mukena', disabled: false } : null,
    evaluate: async (expr: string) => {
      if (expr.startsWith(PRODUCT_SEARCH_BOX))
        return { x: 5, y: 5, w: 100, h: 30, via: 'Enter product name or ID', score: 95, spec, disabled: false };
      if (expr.includes('SEARCH_VALUE') || expr.includes('activeElement')) return { focused: true, ok: true, length: 19 };
      if (expr.includes('PICK_PRODUCT') || expr.includes('byId')) return { rows: 1, kind: 'add', x: 5, y: 9, w: 10, h: 10 };
      if (expr.includes('ANCHOR_STATE') || expr.includes('anchor_container'))
        return attached ? { dialog: false, text: 'add link mukena', images: 1, named: true }
          : { dialog: true, text: 'add link add', images: 0, named: false };
      return null;
    },
    clickAt: async (_x: number, y: number) => { if (y > 8 && y < 10) attached = true; },
    press: async () => {}, selectAll: async () => {}, typeChar: async () => {}, insertText: async () => {},
  };
  const result = await attachProduct(page, { id: '1729753104495117938', name: 'Mukena Safwah' });
  assert.equal(result?.learned?.step, 'product_search');
  assert.deepEqual(result.learned.spec, spec);
  assert.equal(result.learned.proof.filled, true);
  assert.equal(result.learned.proof.results, true);
  assert.equal(result.learned.proof.attached, true);
});

// Pemakaian berikutnya: selector terpelajari dicoba lebih dulu.
test('selector terpelajari dipakai lebih dulu pada posting berikutnya', async () => {
  const clock = { t: 0 }; const tried: unknown[] = [];
  const learnedSpec = [{ xpath: "//input[@placeholder='Enter product name or ID']" }];
  const page = {
    rand: () => 0.5, now: () => clock.t, sleep: async (ms: number) => { clock.t += ms; },
    learned: { product_search: learnedSpec },
    find: async (specs: unknown) => { tried.push(specs);
      return specs === learnedSpec ? { x: 3, y: 3, w: 10, h: 10, text: '', disabled: false } : null; },
    evaluate: async () => null,
  };
  const found = await findProductSearch(page, { timeoutMs: 1000 });
  assert.equal(found.x, 3);
  assert.equal(found.source, 'learned');
  assert.equal(tried[0], learnedSpec, 'terpelajari sebelum selector bawaan');
});

// Server: simpan hanya dengan bukti lengkap; gagal berulang = rollback.
test('server selector terpelajari: bukti wajib, rollback sesudah gagal berulang', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'asko-learned-'));
  process.env.ASKO_DB_PATH = join(dir, 'test.db');
  try {
    const lib = await import('../src/lib/learned-selectors');
    const spec = { xpath: "//input[@placeholder='Enter product name or ID']" };
    assert.equal(lib.saveLearnedSelector({ step: 'product_search', spec, via: 'Enter product name or ID',
      score: 95, release: 2026122504, proof: { filled: true, results: true, attached: false } }), null,
      'bukti belum lengkap tidak disimpan');
    const saved = lib.saveLearnedSelector({ step: 'product_search', spec, via: 'Enter product name or ID',
      score: 95, release: 2026122504, proof: { filled: true, results: true, attached: true } });
    assert.equal(saved?.step, 'product_search');
    assert.ok(saved.learnedAt > 0 && saved.release === 2026122504);
    assert.deepEqual(lib.learnedSelectors().product_search.spec, spec);
    // Selector berbahaya / langkah tak dimodelkan ditolak.
    assert.equal(lib.saveLearnedSelector({ step: 'post', spec, proof: { filled: true, results: true, attached: true } }), null);
    assert.equal(lib.saveLearnedSelector({ step: 'product_search', spec: { xpath: 'javascript:alert(1)' },
      proof: { filled: true, results: true, attached: true } }), null);
    assert.equal(lib.noteLearnedFailure('product_search').rolledBack, false);
    assert.equal(lib.noteLearnedFailure('product_search').rolledBack, true, 'gagal kedua = rollback');
    assert.deepEqual(lib.learnedSelectors(), {});
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
