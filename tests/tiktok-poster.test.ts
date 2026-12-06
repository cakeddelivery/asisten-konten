import assert from 'node:assert/strict';
import test from 'node:test';
import { CHECK_CAPTCHA, CHECK_LOGIN, CHECK_RATE_LIMIT, PICK_PRODUCT, PRODUCT_TITLE, PostError, READ_CAPTION, SELECTORS, captionTokens, runPost, shortProductName } from '../connector/tiktok-poster.mjs';

type Spec = { xpath?: string; css?: string; text?: string };
const names = new Map<unknown, string>(Object.entries(SELECTORS).map(([name, specs]) => [specs, name]));

// A TikTok Studio upload page as the posting steps see it: what is on screen, what was typed, what was clicked.
function studio(options: { absent?: string[]; processedAfter?: number; loginPage?: boolean; mentionBox?: boolean; productRows?: number; titleLength?: number } = {}) {
  let clock = 0;
  let typed = '';
  let caption = '';
  let selected = false;
  let polls = 0;
  let last = '';
  const clicks: string[] = [];
  const keys: string[] = [];
  const files: string[] = [];
  const rect = (text = '') => ({ x: 400, y: 300, w: 120, h: 36, text, disabled: false });
  const page = {
    rand: () => 0.5,
    now: () => clock,
    sleep: async (ms: number) => { clock += ms; },
    async find(specs: Spec[]) {
      const name = names.get(specs) ?? (specs.some(spec => spec.xpath?.includes("@role='option'")) ? 'privacy_option' : 'unknown');
      if (options.absent?.includes(name)) return null;
      if (name === 'processed' && polls++ < (options.processedAfter ?? 0)) return null;
      if (name === 'mentionBox' && !options.mentionBox) return null;
      if (['posted', 'discardDraft', 'contentChecksCancel', 'joyrideSkip', 'gotIt', 'splitWindowNotNow', 'cookieBanner', 'postNow'].includes(name)) return null;
      last = name;
      return rect(name === 'visibility' ? 'Everyone' : '');
    },
    async evaluate(expression: string) {
      if (expression === CHECK_LOGIN) return !!options.loginPage;
      if (expression === CHECK_CAPTCHA || expression === CHECK_RATE_LIMIT) return false;
      if (expression === READ_CAPTION) { caption = typed; return typed; }
      if (expression === PRODUCT_TITLE) { if (!options.titleLength) return null; last = 'product_title'; return { length: options.titleLength, limit: 30, x: 500, y: 400, w: 300, h: 36 }; }
      if (expression.startsWith(PICK_PRODUCT)) { last = 'product_row'; return (options.productRows ?? 1) ? { rows: 1, x: 300, y: 200, w: 16, h: 16 } : { rows: 0 }; }
      return null;
    },
    async clickAt() { clicks.push(last); },
    async press(key: string) { keys.push(key); if (key === 'Backspace' && selected) { typed = ''; selected = false; } if (key === 'Enter') typed += '\n'; },
    async selectAll() { selected = true; },
    async typeChar(ch: string) { typed += ch; },
    async setFile(_specs: Spec[], path: string) { files.push(path); return true; },
    async screenshot() { return Buffer.alloc(0); },
    url: async () => clock > 0 ? 'https://www.tiktok.com/tiktokstudio/content' : 'https://www.tiktok.com/tiktokstudio/upload',
  };
  return { page, clicks, keys, files, caption: () => caption, typed: () => typed };
}

const CAPTION = 'Mukena adem dipakai.\n\nKamu suka warna apa? Tulis di komentar ya.\n\n#mukena #mukenarayon';

test('the caption is split into words, whitespace and hashtags as a person types it', () => {
  assert.deepEqual(captionTokens('Adem.\n\n#mukena #rayon'), [{ word: 'Adem.', tag: false }, { space: '\n\n' }, { word: '#mukena', tag: true }, { space: ' ' }, { word: '#rayon', tag: true }]);
});

test('a full post: upload, wait for processing, type the caption, keep "Everyone", tag the product, press Post', async () => {
  const run = studio({ processedAfter: 3 });
  await runPost(run.page, { videoPath: '/tmp/v.mp4', caption: CAPTION, privacy: 'public', product: { id: '1729384756', name: 'Mukena Safwah' } });
  assert.deepEqual(run.files, ['/tmp/v.mp4']);
  // Typed key by key, line breaks as Enter; the hashtag's closing space is not doubled.
  assert.equal(run.caption().replace(/\s+$/, ''), CAPTION);
  // The order of the clicks follows the page: caption, privacy (already Everyone), product dialog, Post last.
  const order = ['caption', 'visibility', 'addLink', 'productSearch', 'product_row', 'next', 'add', 'post'];
  const seen = order.map(name => run.clicks.lastIndexOf(name));
  assert.ok(seen.every(index => index >= 0), 'every step clicked: ' + run.clicks.join(','));
  assert.deepEqual([...seen].sort((a, b) => a - b), seen);
  assert.equal(run.clicks.at(-1), 'post');
});

test('no "Add link" on the page: nothing is posted, and it is not tried again by itself', async () => {
  const run = studio({ absent: ['addLink'] });
  await assert.rejects(runPost(run.page, { videoPath: '/tmp/v.mp4', caption: 'Halo', product: { name: 'Mukena' } }),
    (error: unknown) => error instanceof PostError && error.code === 'product_link_unavailable' && !error.retry);
  assert.ok(!run.clicks.includes('post'));
});

test('a video TikTok never finishes processing fails before Post, so it may be tried again', async () => {
  const run = studio({ absent: ['processed'] });
  await assert.rejects(runPost(run.page, { videoPath: '/tmp/v.mp4', caption: 'Halo' }),
    (error: unknown) => error instanceof PostError && error.code === 'ui_changed_processing' && error.retry);
  assert.ok(!run.clicks.includes('post'));
});

test('a signed-out window is reported as such', async () => {
  const run = studio({ loginPage: true });
  await assert.rejects(runPost(run.page, { videoPath: '/tmp/v.mp4', caption: 'Halo' }),
    (error: unknown) => error instanceof PostError && error.code === 'tiktok_login_required');
  assert.deepEqual(run.files, []);
});

test('without a product nothing is tagged, and "Only you" is chosen when asked', async () => {
  const run = studio();
  await runPost(run.page, { videoPath: '/tmp/v.mp4', caption: 'Tes privat', privacy: 'private' });
  assert.ok(!run.clicks.includes('addLink'));
  assert.ok(run.clicks.indexOf('privacy_option') > run.clicks.indexOf('visibility'));
});

test('the product picker never takes a lone search result that is a different product', () => {
  const row = (text: string) => ({ innerText: text, querySelector: () => ({ getBoundingClientRect: () => ({ left: 10, top: 20, width: 16, height: 16 }), scrollIntoView() {} }),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 20 }), scrollIntoView() {} });
  const pick = (rows: ReturnType<typeof row>[], id: string, name: string, byId: boolean) => {
    const saved = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = { querySelectorAll: () => rows };
    try { return (0, eval)(PICK_PRODUCT)(id, name, byId); } finally { (globalThis as { document?: unknown }).document = saved; }
  };
  assert.equal(pick([row('Gamis Rayon Polos Hitam Rp89.000')], '', 'Mukena Safwah Rayon Premium', false).x, undefined, 'a lone wrong result is left alone');
  assert.equal(pick([row('MUKENA SAFWAH rayon   premium dewasa Rp120.000')], '', 'Mukena Safwah Rayon Premium', false).x, 18, 'the same product, written differently');
  assert.equal(pick([row('Premium Rayon Mukena Safwah')], '', 'Mukena Safwah Rayon Premium', false).x, 18, 'every word of the name');
  assert.equal(pick([row('Mukena Safwah Katun')], '', 'Mukena Safwah Rayon Premium', false).x, undefined, 'a sibling product is not the product');
  assert.equal(pick([row('Mukena Safwah Rayon Premium')], '1729384756', '', true).x, 18, 'the only result of a search by the product ID');
  assert.equal(pick([row('A'), row('B 1729384756')], '1729384756', '', true).y, 28, 'the row that prints the ID');
  assert.equal(pick([row('A'), row('B')], '1729384756', '', true).x, undefined, 'several results without the ID: none');
});

test('a product name longer than TikTok allows on the video is shortened before "Add"', async () => {
  assert.equal(shortProductName('AG - Jisoo Blazer [Tanpa Inner] Wanita Long Outer Tali Ikat Pinggang', 30), 'AG - Jisoo Blazer');
  assert.equal(shortProductName('Jisoo Blazer [Tanpa Inner] Wanita Long Outer', 30), 'Jisoo Blazer [Tanpa Inner]');
  assert.equal(shortProductName('Mukena Safwah Rayon Premium', 30), 'Mukena Safwah Rayon Premium');
  assert.equal(shortProductName('Supercalifragilisticexpialidocious-longword', 10), 'Supercalif');
  const name = 'AG - Jisoo Blazer [Tanpa Inner] Wanita Long Outer Tali Ikat Pinggang';
  const run = studio({ titleLength: name.length });
  await runPost(run.page, { videoPath: '/tmp/v.mp4', caption: 'Halo', product: { id: '1729753104495117938', name } });
  const at = (step: string) => run.clicks.lastIndexOf(step);
  assert.ok(at('product_title') > at('next') && at('product_title') < at('add'), 'name box edited between Next and Add: ' + run.clicks.join(','));
  assert.ok(run.typed().endsWith('AG - Jisoo Blazer'));
});
