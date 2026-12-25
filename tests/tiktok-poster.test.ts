import assert from 'node:assert/strict';
import test from 'node:test';
import { ADAPT, ELEMENT_AT, adaptable, AI_LABEL, CONTENT_CHECK, ANCHOR_STATE, CALENDAR, anchorAttached, productWords, CHECK_CAPTCHA, CHECK_LOGIN, CHECK_RATE_LIMIT, LOCAL_PARTS, PICK_PRODUCT, READ_SCHEDULE, dateShows, timeShows, PRODUCT_TITLE, PostError, READ_CAPTION, SELECTORS, captionTokens, runPost, shortProductName } from '../connector/tiktok-poster.mjs';

type Spec = { xpath?: string; css?: string; text?: string };
const names = new Map<unknown, string>(Object.entries(SELECTORS).map(([name, specs]) => [specs, name]));

// A TikTok Studio upload page as the posting steps see it: what is on screen, what was typed, what was clicked.
function studio(options: { aiLabel?: 'off' | 'missing'; contentCheck?: 'off' | 'missing' | 'dialog'; absent?: string[]; processedAfter?: number; loginPage?: boolean; mentionBox?: boolean; productRows?: number; titleLength?: number; dropKeysAfter?: number; noPaste?: boolean } = {}) {
  let clock = 0;
  let typed = '';
  let caption = '';
  let selected = false;
  let polls = 0;
  let last = '';
  let aiOn = options.aiLabel !== 'off';
  let checkOn = options.contentCheck !== 'off' && options.contentCheck !== 'dialog';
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
      if (name === 'aiLabelTurnOn' && aiOn) return null;
      if (name === 'contentChecksTurnOn' && checkOn) return null;
      if (['scheduleAllow', 'showMore', 'posted', 'discardDraft', 'joyrideSkip', 'gotIt', 'splitWindowNotNow', 'cookieBanner', 'postNow'].includes(name)) return null;
      last = name;
      return rect(name === 'visibility' ? 'Everyone' : '');
    },
    async evaluate(expression: string) {
      if (expression === CHECK_LOGIN) return !!options.loginPage;
      if (expression === CHECK_CAPTCHA || expression === CHECK_RATE_LIMIT) return false;
      if (expression === AI_LABEL) { if (options.aiLabel === 'missing') return null; last = 'ai_switch'; return { on: aiOn, x: 600, y: 700, w: 30, h: 16 }; }
      if (expression === CONTENT_CHECK) { if (options.contentCheck === 'missing') return null; last = 'check_switch'; return { on: checkOn, x: 600, y: 760, w: 30, h: 16 }; }
      if (expression === READ_CAPTION) { caption = typed; return typed; }
      if (expression === PRODUCT_TITLE) { if (!options.titleLength) return null; last = 'product_title'; return { length: options.titleLength, limit: 30, x: 500, y: 400, w: 300, h: 36 }; }
      if (expression.startsWith(PICK_PRODUCT)) { last = 'product_row'; return (options.productRows ?? 1) ? { rows: 1, x: 300, y: 200, w: 16, h: 16 } : { rows: 0 }; }
      return null;
    },
    async clickAt() { clicks.push(last); if (last === 'aiLabelTurnOn') aiOn = true; if (last === 'contentChecksTurnOn' || last === 'check_switch') checkOn = true; },
    async press(key: string) { keys.push(key); if (key === 'Backspace' && selected) { typed = ''; selected = false; } if (key === 'Enter') typed += '\n'; },
    async selectAll() { selected = true; },
    // dropKeysAfter: keys typed one by one stop arriving after that many letters (the focus moved away).
    async typeChar(ch: string) { if (options.dropKeysAfter === undefined || typed.length < options.dropKeysAfter) typed += ch; },
    async insertText(text: string) { if (!options.noPaste) typed += text; },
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
  const seen = order.map((name, index) => index === 0 ? run.clicks.indexOf(name) : run.clicks.lastIndexOf(name)); // final caption verify may re-click caption last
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
});

// TikTok Studio's scheduler on top of the upload page: the Schedule choice, a calendar and a time list.
function scheduling(options: { option?: 'missing' | 'disabled'; shows?: { date: string; time: string }; button?: string; months?: number; confirmed?: boolean } = {}) {
  const run = studio();
  const base = run.page;
  const at = Date.parse('2026-12-07T12:05:00Z');
  let monthMoves = options.months ?? 0;
  const picked: string[] = [];
  const page = {
    ...base,
    async find(specs: Spec[], mark?: boolean) {
      const name = names.get(specs);
      if (name === 'scheduleOption') return options.option === 'missing' ? null : { x: 10, y: 10, w: 80, h: 20, text: 'Schedule', disabled: options.option === 'disabled' };
      if (name === 'post') { picked.push('post'); return { x: 10, y: 10, w: 80, h: 20, text: options.button ?? 'Schedule', disabled: false }; }
      if (name === 'scheduled') return options.confirmed === false ? null : { x: 1, y: 1, w: 1, h: 1, text: 'Video scheduled', disabled: false };
      if (name === 'datePicker' || name === 'timePicker') { picked.push(name); return { x: 10, y: 10, w: 80, h: 20, text: '', disabled: false }; }
      if (!name && specs[0]?.xpath?.includes('timepicker-left')) { picked.push('hour:' + specs[0].xpath!.match(/=(\d+)\]/)![1]); return { x: 1, y: 1, w: 10, h: 10, text: '', disabled: false }; }
      if (!name && specs[0]?.xpath?.includes('timepicker-right')) { picked.push('minute:' + specs[0].xpath!.match(/=(\d+)\]/)![1]); return { x: 1, y: 1, w: 10, h: 10, text: '', disabled: false }; }
      return base.find(specs);
    },
    async evaluate(expression: string) {
      // The browser's clock is UTC+7 here (WIB), as on an Indonesian PC.
      if (expression === LOCAL_PARTS(at)) return { y: 2026, m: 12, d: 7, h: 19, min: 5 };
      if (expression.startsWith(CALENDAR)) { if (monthMoves > 0) { monthMoves--; picked.push('next-month'); return { move: 1, x: 5, y: 5 }; } picked.push('day'); return { x: 5, y: 5 }; }
      if (expression === READ_SCHEDULE) return options.shows ?? { date: '2026-12-07', time: '19:05' };
      return base.evaluate(expression);
    },
  };
  return { ...run, page, picked, at };
}

test('a video is scheduled in TikTok Studio for the time Asiko gave: Schedule, the day, the hour, the minute', async () => {
  const run = scheduling({ months: 1 });
  const result = await runPost(run.page, { videoPath: '/tmp/v.mp4', caption: CAPTION, scheduleAt: run.at });
  assert.deepEqual(result, { scheduled: true, aiLabel: true, contentCheck: true, coverVerified: false });
  assert.deepEqual(run.picked, ['datePicker', 'next-month', 'day', 'timePicker', 'hour:19', 'minute:5', 'post']);
});

test('anything off about the schedule stops before publishing, as schedule_unavailable', async () => {
  for (const [label, options] of [
    ['no Schedule choice', { option: 'missing' }], ['Schedule switched off', { option: 'disabled' }],
    ['the field shows another time', { shows: { date: '2026-12-07', time: '19:10' } }],
    ['the field shows another day', { shows: { date: '2026-12-08', time: '19:05' } }],
    ['the button would post now', { button: 'Post' }],
  ] as const) {
    const run = scheduling(options);
    await assert.rejects(runPost(run.page, { videoPath: '/tmp/v.mp4', caption: CAPTION, scheduleAt: run.at }),
      (error: PostError) => error.message === 'schedule_unavailable', label);
    assert.ok(!run.clicks.includes('post'), label + ': Post/Schedule was never pressed');
  }
});

test('the date and time fields are read in the formats TikTok shows', () => {
  const want = { y: 2026, m: 12, d: 7, h: 19, min: 5 };
  for (const text of ['2026-12-07', '07/12/2026', '12/07/2026', 'Dec 7, 2026', '7 Des 2026']) assert.ok(dateShows(text, want), text);
  for (const text of ['2026-12-08', '2026-11-07', '7 Nov 2026', '']) assert.ok(!dateShows(text, want), text);
  for (const text of ['19:05', '7:05 PM', '07:05 pm']) assert.ok(timeShows(text, want), text);
  for (const text of ['19:00', '7:05 AM', '']) assert.ok(!timeShows(text, want), text);
});

test('a tagged product is recognised on the post without the old chip class (TikTok Studio, December 2026)', async () => {
  for (const [label, after, ok] of [
    ['its name in the link area', { dialog: false, text: 'add link gamis malaysia layer', images: 1, named: true }, true],
    ['its picture', { dialog: false, text: 'add link', images: 1, named: false }, true],
    ['the dialog still open', { dialog: true, text: 'add link gamis', images: 1, named: true }, false],
    ['nothing new', { dialog: false, text: 'add link add', images: 0, named: false }, false],
  ] as const) {
    const run = studio({ absent: ['productChip'] });
    let states = 0;
    const page = { ...run.page, async evaluate(expression: string) {
      if (expression.startsWith(ANCHOR_STATE)) return states++ === 0 ? { dialog: false, text: 'add link add', images: 0, named: false } : after;
      return run.page.evaluate(expression);
    } };
    const post = runPost(page, { videoPath: '/tmp/v.mp4', caption: CAPTION, privacy: 'public', product: { id: '1729753104495117938', name: 'Gamis Malaysia Layer Elegan // Gamis Crinkle' } });
    if (ok) await post; else await assert.rejects(post, (error: PostError) => error.message === 'product_not_attached', label);
  }
  assert.deepEqual(productWords('AG - Jisoo Blazer [Tanpa Inner] Wanita'), ['jisoo', 'blazer', 'tanpa', 'inner']);
  assert.equal(anchorAttached(undefined, null), false);
});

test('an unsaved earlier upload ("Continue editing?" banner, then "Discard this video?") is discarded before the new upload', async () => {
  // The banner is matched outside a dialog too (TikTok Studio, December 2026).
  assert.ok(SELECTORS.discardDraft.some(spec => spec.xpath?.includes('Continue editing') && !spec.xpath.startsWith("//div[@role='dialog'")));
  const run = studio();
  let shown = 2;
  const order: string[] = [];
  const page = { ...run.page,
    async find(specs: Spec[]) {
      if (specs === SELECTORS.discardDraft) return shown > 0 ? { x: 40, y: 36, w: 60, h: 21, text: 'Discard', disabled: false } : null;
      return run.page.find(specs);
    },
    async clickAt(...args: unknown[]) { if (shown > 0) { shown--; order.push('discard'); return; } return (run.page.clickAt as (...a: unknown[]) => Promise<void>)(...args); },
    async setFile(specs: Spec[], path: string) { order.push('upload'); return run.page.setFile(specs, path); },
  };
  await runPost(page, { videoPath: '/tmp/v.mp4', caption: CAPTION, privacy: 'public' });
  assert.deepEqual(order.slice(0, 3), ['discard', 'discard', 'upload']);
});

test('the product photo becomes the cover: Edit cover, Upload cover, the photo, Confirm; the post goes on', async () => {
  const run = studio();
  let dialog = false;
  const order: string[] = [];
  const results: string[] = [];
  const page = { ...run.page,
    async find(specs: Spec[]) {
      if (specs === SELECTORS.editCover) return dialog ? null : { x: 10, y: 10, w: 80, h: 30, text: 'Edit cover', disabled: false, name: 'editCover' };
      if (specs === SELECTORS.coverDialog) return dialog ? { x: 0, y: 0, w: 600, h: 600, text: '', disabled: false } : null;
      if (specs === SELECTORS.coverUploadTab) return dialog ? { x: 20, y: 20, w: 80, h: 30, text: 'Upload cover', disabled: false, name: 'coverUploadTab' } : null;
      if (specs === SELECTORS.coverConfirm) return dialog ? { x: 30, y: 30, w: 80, h: 30, text: 'Confirm', disabled: false, name: 'coverConfirm' } : null;
      return run.page.find(specs);
    },
    async clickAt(x: number, y: number) {
      if (x === 10 && y === 10 && !dialog) { order.push('editCover'); dialog = true; return; }
      if (dialog && x === 20 && y === 20) { order.push('upload_tab'); return; }
      if (dialog && x === 30 && y === 30) { order.push('confirm'); dialog = false; return; }
      return (run.page.clickAt as (...a: unknown[]) => Promise<void>)(x, y);
    },
    async setFile(specs: Spec[], path: string) { order.push(specs === SELECTORS.coverFileInput ? 'cover:' + path : 'video:' + path); return true; },
  };
  await runPost(page, { videoPath: '/tmp/v.mp4', coverPath: '/tmp/v-cover.jpg', onCover: (result: string) => { results.push(result); }, caption: CAPTION, privacy: 'public' });
  assert.deepEqual(order, ['video:/tmp/v.mp4', 'editCover', 'upload_tab', 'cover:/tmp/v-cover.jpg', 'confirm']);
  assert.deepEqual(results, ['set']);
  assert.equal(run.clicks.at(-1), 'post');
});

test('"AI-generated content" is always turned on before Post (Turn on in its dialog); without it nothing is posted', async () => {
  const run = studio({ aiLabel: 'off' });
  await runPost(run.page, { videoPath: '/tmp/v.mp4', caption: CAPTION, privacy: 'public' });
  const at = run.clicks.indexOf('ai_switch');
  assert.ok(at >= 0 && run.clicks.indexOf('aiLabelTurnOn') > at && run.clicks.indexOf('post') > at, run.clicks.join(','));
  assert.ok(SELECTORS.aiLabelTurnOn.every(spec => spec.xpath?.includes("not(contains(., 'automatic content checks'))")), 'AI dialog only');
  assert.ok(SELECTORS.contentChecksTurnOn.every(spec => spec.xpath?.includes('automatic content checks')), 'content-checks dialog has its own Turn on');

  const missing = studio({ aiLabel: 'missing' });
  await assert.rejects(runPost(missing.page, { videoPath: '/tmp/v.mp4', caption: CAPTION, privacy: 'public' }),
    (error: unknown) => error instanceof PostError && error.code === 'ai_label_not_set');
  assert.ok(!missing.clicks.includes('post'));
});

test('the product dialog\'s Next and Add are only the popup\'s own buttons on top, never the form\'s "+ Add" behind it', () => {
  for (const name of ['next', 'add', 'scheduleAllow', 'aiLabelTurnOn', 'contentChecksTurnOn'] as const)
    assert.ok((SELECTORS[name] as { top?: boolean }[]).every(spec => spec.top === true), name);
  assert.ok(!(SELECTORS.add as { text?: string }[]).some(spec => spec.text), 'no bare "Add" text: the form has one too');
});

test('a cover that cannot be set retries pre-Post, never posts with the wrong cover', async () => {
  const run = studio({ absent: ['editCover'] });
  const results: string[] = [];
  await assert.rejects(runPost(run.page, { videoPath: '/tmp/v.mp4', coverPath: '/tmp/c.jpg', onCover: (result: string) => { results.push(result); }, caption: CAPTION, privacy: 'public' }),
    (error: unknown) => error instanceof PostError && error.code === 'cover_not_set' && error.retry);
  assert.deepEqual(results, ['edit_cover']);
  assert.ok(!run.clicks.includes('post'), 'locked cover failed: nothing posted');

  // The dialog opens but Confirm never appears: it is closed with Cancel, and the post still goes out.
  const stuck = studio({ absent: ['coverConfirm'] });
  const seen: string[] = [];
  await assert.rejects(runPost(stuck.page, { videoPath: '/tmp/v.mp4', coverPath: '/tmp/c.jpg', onCover: (result: string) => { seen.push(result); }, caption: CAPTION, privacy: 'public' }),
    (error: unknown) => error instanceof PostError && error.code === 'cover_not_set' && error.retry);
  assert.deepEqual(seen, ['cover_confirm']);
  assert.ok(stuck.clicks.includes('coverCancel'));
  assert.ok(!stuck.clicks.includes('post'));
});


// ---------- adapting to a changed page (ADAPT) ----------

const POST_SPEC = { xpath: "//button[normalize-space(.)='Posting']", top: true };
function withElementAt(run: ReturnType<typeof studio>, answer: unknown) {
  const evaluate = run.page.evaluate;
  const asked: string[] = [];
  Object.assign(run.page, { screenshot: async () => Buffer.from('png'), async evaluate(expression: string) {
    if (expression.includes('innerWidth')) return { w: 1000, h: 800 };
    if (expression.startsWith(ELEMENT_AT)) { asked.push(expression); return answer; }
    return evaluate(expression);
  } });
  return asked;
}

test('TikTok moved the Post button: Gemini points at it, the button there is checked and pressed; the way is a candidate until verified', async () => {
  const run = studio({ absent: ['post'] });
  const asked = withElementAt(run, { x: 900, y: 760, w: 90, h: 36, text: 'Posting', spec: POST_SPEC, disabled: false });
  const learned: Record<string, unknown[]> = {};
  const heard: { step: string; ok: boolean; text?: string }[] = [];
  adaptable(run.page, { learned, onAdapt: result => { heard.push(result); },
    locate: async ({ step, labels, image }: { step: string; labels: string[]; image: Buffer }) => {
      assert.equal(step, 'post'); assert.ok(labels.includes('Post') && labels.includes('Posting')); assert.ok(Buffer.isBuffer(image));
      return { found: true, box: [940, 850, 960, 950] };
    } });
  await runPost(run.page, { videoPath: '/tmp/v.mp4', caption: 'Halo' });
  // The middle of Gemini's box (0-1000 scale) on a 1000×800 page, checked against the Post rule.
  assert.equal(asked.length, 1);
  assert.ok(asked[0].startsWith(`${ELEMENT_AT}(900, 760, ${JSON.stringify(ADAPT.post)})`));
  // Self-healing: not persisted on sight — candidate only, stored after
  // the step outcome verifies (product_search chain in attachProduct).
  assert.equal(learned.post, undefined);
  assert.deepEqual((run.page as any).learnCandidate, { step: 'post', spec: POST_SPEC, via: 'Posting', source: 'adapt' });
  assert.deepEqual(heard.map(item => [item.step, item.ok, item.text]), [['post', true, 'Posting']]);
});

test('an element Gemini points at that is not the expected button is never pressed', async () => {
  const run = studio({ absent: ['post'] });
  withElementAt(run, null);
  const heard: { ok: boolean; reason?: string }[] = [];
  adaptable(run.page, { locate: async () => ({ found: true, box: [940, 850, 960, 950] }), onAdapt: result => { heard.push(result); } });
  await assert.rejects(runPost(run.page, { videoPath: '/tmp/v.mp4', caption: 'Halo' }),
    (error: unknown) => error instanceof PostError && error.code === 'ui_changed_post' && error.retry);
  assert.ok(!run.clicks.includes('post'));
  assert.deepEqual(heard.map(item => [item.ok, item.reason]), [[false, 'not_verified']]);
});

test('Gemini not available: the step fails as before and the reason is heard', async () => {
  const run = studio({ absent: ['post'] });
  withElementAt(run, null);
  const heard: { ok: boolean; reason?: string }[] = [];
  adaptable(run.page, { locate: async () => ({ found: false, reason: 'gemini_not_connected' }), onAdapt: result => { heard.push(result); } });
  await assert.rejects(runPost(run.page, { videoPath: '/tmp/v.mp4', caption: 'Halo' }), (error: unknown) => error instanceof PostError && error.code === 'ui_changed_post');
  assert.deepEqual(heard.map(item => [item.ok, item.reason]), [[false, 'gemini_not_connected']]);
});

test('a way learned earlier is tried before Gemini is asked again', async () => {
  const run = studio({ absent: ['post'] });
  let asked = 0;
  adaptable(run.page, { learned: { post: [POST_SPEC] }, locate: async () => { asked++; return null; } });
  await runPost(run.page, { videoPath: '/tmp/v.mp4', caption: 'Halo' });
  assert.equal(asked, 0);
});

test('every step that can adapt names what it looks for and how its label is checked', () => {
  for (const [step, rule] of Object.entries(ADAPT)) {
    assert.ok(rule.want.length > 10, step);
    assert.ok(['button', 'editable', 'input', 'select', 'choice', 'field'].includes(rule.kind), step);
    if (rule.kind === 'button') assert.ok(rule.labels.length, step);
  }
  // The Post button is matched exactly: "Discard", "Save draft" or "Post now?" never pass.
  assert.ok(!(ADAPT.post as { loose?: boolean }).loose);
  assert.ok(ADAPT.product_next.dialog && ADAPT.product_add.dialog);
});

test('a long caption that loses letters while typed key by key is put in again line by line, and checked', async () => {
  const run = studio({ dropKeysAfter: 20 });
  await runPost(run.page, { videoPath: '/tmp/v.mp4', caption: CAPTION, privacy: 'public' });
  assert.equal(run.caption().replace(/\s+$/, ''), CAPTION, 'the whole caption, with its line breaks');
  assert.ok(run.clicks.filter(name => name === 'caption').length >= 2, 'the caption box is clicked again for the second try (and re-focused per line)');
  assert.equal(run.clicks.at(-1), 'post');
});

test('a caption that still does not arrive stops the post before Post, says how much arrived, and may be tried again', async () => {
  const run = studio({ dropKeysAfter: 5, noPaste: true });
  await assert.rejects(runPost(run.page, { videoPath: '/tmp/v.mp4', caption: CAPTION }),
    (error: unknown) => error instanceof PostError && error.code === 'caption_not_set' && error.retry && /caption terbaca \d+ dari \d+ karakter/.test(String((error as PostError & { detail?: string }).detail)));
  assert.ok(!run.clicks.includes('post'));
});

test('automatic content checks are turned on and verified before Post/Schedule; unverified means nothing is posted', async () => {
  const off = studio({ contentCheck: 'off' });
  await runPost(off.page, { videoPath: '/tmp/v.mp4', caption: CAPTION, privacy: 'public' });
  assert.ok(off.clicks.indexOf('contentChecksTurnOn') >= 0 && off.clicks.indexOf('post') > off.clicks.indexOf('contentChecksTurnOn'), off.clicks.join(','));

  const dialog = studio({ contentCheck: 'dialog' });
  await runPost(dialog.page, { videoPath: '/tmp/v.mp4', caption: CAPTION, privacy: 'public' });
  assert.ok(dialog.clicks.includes('contentChecksTurnOn') && dialog.clicks.at(-1) === 'post', dialog.clicks.join(','));

  const missing = studio({ contentCheck: 'missing' });
  await assert.rejects(runPost(missing.page, { videoPath: '/tmp/v.mp4', caption: CAPTION, privacy: 'public' }),
    (error: unknown) => error instanceof PostError && error.code === 'content_check_not_set' && error.retry);
  assert.ok(!missing.clicks.includes('post'), 'never posted unchecked');
});
