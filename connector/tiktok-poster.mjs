import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

// Posts a finished video in TikTok Studio, in a Chrome window where the owner is signed in to TikTok (on the VPS:
// the same window as Flow). It does what a person does: open the upload page, pick the video, wait until TikTok has
// processed it, type the caption, choose who may watch, tag the product (yellow cart) and press Post. Every click
// moves the mouse there first and every caption is typed key by key, with irregular pauses.
//
// The selectors and the order of the steps come from a driver that already posted to this account successfully
// (TikTok Studio, December 2026). Each element has a list of ways to find it: a stable data-e2e or class first,
// visible text (English and Indonesian) as fallbacks. When none matches, the step fails with a clear code and a
// screenshot is kept in the connector folder (post-debug), so the page change can be seen.

export const UPLOAD_URL = "https://www.tiktok.com/tiktokstudio/upload?from=webapp";

// Specs: { xpath } | { css } | { text, exact? } (visible text of a button-like element), tried in order.
export const SELECTORS = Object.freeze({
  root: [{ css: "#root" }],
  fileInput: [{ css: 'input[type="file"][accept*="video"]', hidden: true }, { css: 'input[type="file"]', hidden: true }],
  selectVideos: [{ text: "Select videos" }, { text: "Select video" }, { text: "Pilih video" }],
  // Upload finished and processed: the resolution label appears next to the file name.
  processed: [{ xpath: "//div[contains(@class, 'resolution-label-text')]" }],
  uploadStatus: [{ css: '[data-e2e="upload_status_container"]' }],
  // "A video you were editing wasn't saved. Continue editing?" from an earlier, unfinished upload.
  // Since December 2026 this is a banner above the upload area ("A video you were editing wasn't saved. Continue
  // editing?" with Discard / Continue), no longer a dialog: left alone, it holds the new upload back.
  discardDraft: [{ xpath: "//div[@role='dialog' or @aria-modal='true']//button[.//div[text()='Discard'] or normalize-space(.)='Discard' or normalize-space(.)='Buang']" },
    { xpath: "//button[(normalize-space(.)='Discard' or normalize-space(.)='Buang') and (following::button[1][normalize-space(.)='Continue' or normalize-space(.)='Lanjutkan'] or ancestor::div[contains(., 'Continue editing') or contains(., 'Lanjutkan mengedit') or contains(., 'wasn')][1])]" }],
  // The same unsaved-video question DURING a post (this job's video is
  // already uploaded, caption filled): only "Continue editing" is safe —
  // Discard would throw this job's video away. Scoped to a container that
  // actually asks about the unsaved video, never a bare Continue elsewhere.
  continueEditing: [{ xpath: "//*[@role='dialog' or @aria-modal='true' or contains(@class,'TUXModal') or contains(@class,'Modal') or contains(@class,'modal') or contains(@class,'banner') or contains(@class,'Banner')][contains(., 'Continue editing') or contains(., 'Lanjutkan mengedit') or contains(., \"wasn't saved\") or contains(., 'belum tersimpan') or contains(., 'not saved')]//button[normalize-space(.)='Continue' or normalize-space(.)='Lanjutkan' or normalize-space(.)='Continue editing' or normalize-space(.)='Lanjutkan mengedit']", top: true },
    { xpath: "//button[(normalize-space(.)='Continue' or normalize-space(.)='Lanjutkan') and ancestor::div[contains(., 'Continue editing') or contains(., 'Lanjutkan mengedit') or contains(., 'wasn') or contains(., 'belum tersimpan')][1]]", top: true }],
  // "Turn on automatic content checks?": Turn on (owner's order, 2026-12-18) — content checks are mandatory,
  // exactly like the AI label, and verified active before Post/Schedule is pressed.
  contentChecksTurnOn: [{ xpath: "//*[@role='dialog' or @aria-modal='true' or contains(@class,'TUXModal') or contains(@class,'Modal') or contains(@class,'modal')][contains(., 'automatic content checks') or contains(., 'content check') or contains(., 'copyright check') or contains(., 'pemeriksaan konten') or contains(., 'cek konten') or contains(., 'pemeriksaan hak cipta') or contains(., 'cek hak cipta')]//button[normalize-space(.)='Turn on' or normalize-space(.)='Aktifkan' or normalize-space(.)='Nyalakan' or normalize-space(.)='Enable']", top: true }],
  joyrideSkip: [{ xpath: "//button[contains(., 'Skip')]" }, { text: "Lewati" }],
  gotIt: [{ text: "Got it" }, { text: "Mengerti" }],
  splitWindowNotNow: [{ xpath: "//button[./div[text()='Not now']]" }, { text: "Not now" }, { text: "Lain kali" }],
  cookieBanner: [{ css: "tiktok-cookie-banner div.button-wrapper button" }],
  // Only the caption container itself: a generic first-contenteditable
  // fallback can type into / verify some other field as the caption.
  caption: [{ css: '[data-e2e="caption_container"] [contenteditable="true"]' }],
  mentionBox: [{ xpath: "//div[contains(@class, 'mention-list-popover')]" }],
  visibility: [{ xpath: "//div[@data-e2e='video_visibility_container']//button[@role='combobox']" }, { xpath: "//div[contains(@class,'tiktok-select-selector')]" }],
  addLink: [{ xpath: "//div[@data-e2e='anchor_container']//button[contains(@class, 'Button__root') and contains(., 'Add')]" },
    { xpath: "//button[contains(@class, 'Button__root') and contains(., 'Add')]" }, { text: "Add link" }, { text: "Tambahkan tautan" }, { text: "Tambah tautan" }],
  // Layered on purpose (2026-12-25 recurrence): TikTok keeps renaming this
  // box ("Search products" -> "Enter product name or ID" style wordings, a
  // drawer instead of a dialog, aria-label instead of placeholder), and a
  // placeholder-only list broke posting twice. Exact/known wordings first,
  // then role/aria/data-e2e shapes; PRODUCT_SEARCH_BOX below scores whatever
  // is left by context, and only then does Gemini adapt get asked.
  productSearch: [{ xpath: "//input[@placeholder='Search products']" }, { xpath: "//input[contains(@placeholder, 'Search product')]" }, { xpath: "//input[contains(@placeholder, 'Cari produk')]" },
    { xpath: "//input[contains(@placeholder, 'product name or ID') or contains(@placeholder, 'nama atau ID') or contains(@placeholder, 'nama/ID') or contains(@placeholder, 'Product name') or contains(@placeholder, 'Nama produk')]" },
    { xpath: "//*[@role='searchbox' and (contains(@aria-label, 'product') or contains(@aria-label, 'produk') or contains(@aria-label, 'Search') or contains(@aria-label, 'Cari'))]" },
    { xpath: "//input[contains(@aria-label, 'Search product') or contains(@aria-label, 'Cari produk') or contains(@aria-label, 'product name') or contains(@aria-label, 'nama produk') or contains(@aria-label, 'ID produk')]" },
    { xpath: "//*[contains(@data-e2e, 'product') and contains(@data-e2e, 'search')]//input | //input[contains(@data-e2e, 'product') and contains(@data-e2e, 'search')]" },
    { xpath: "//*[@role='dialog' or @aria-modal='true' or contains(@class,'TUXModal') or contains(@class,'drawer') or contains(@class,'Drawer')]//input[@type='search' or @role='searchbox' or contains(@placeholder, 'Search') or contains(@placeholder, 'Cari') or contains(@placeholder, 'Ketik') or contains(@placeholder, 'Enter')]" }],
  // A variant first step after "Add link": choose the product source
  // ("Products" / "Showcase products" / "Produk etalase") before the
  // search box exists. Exact labels only, inside a dialog/drawer, on top:
  // never a bare "Add" (the form behind the popup has one too).
  productEntry: [{ xpath: "//*[@role='dialog' or @aria-modal='true' or contains(@class,'TUXModal') or contains(@class,'drawer') or contains(@class,'Drawer')]//*[self::button or @role='button' or @role='radio' or @role='option' or self::label][normalize-space(.)='Products' or normalize-space(.)='Product' or normalize-space(.)='Produk' or normalize-space(.)='Showcase products' or normalize-space(.)='Produk etalase' or normalize-space(.)='Add product links' or normalize-space(.)='Tambahkan tautan produk' or normalize-space(.)='TikTok Shop']", top: true }],
  // Some layouts search only via their own button, not Enter.
  productSearchButton: [{ xpath: "//*[@role='dialog' or @aria-modal='true' or contains(@class,'TUXModal') or contains(@class,'drawer') or contains(@class,'Drawer')]//button[normalize-space(.)='Search' or normalize-space(.)='Cari' or @aria-label='Search' or @aria-label='Cari']", top: true }],
  // Next and Add of the product dialog: only the buttons of the open popup that are really on top. The form's own
  // "+ Add" (behind the popup) once took the click, and the post hung on the product list (December 2026).
  next: [{ xpath: "//*[@role='dialog' or @aria-modal='true' or contains(@class,'TUXModal') or contains(@class,'Modal') or contains(@class,'modal')]//button[normalize-space(.)='Next' or normalize-space(.)='Berikutnya' or normalize-space(.)='Selanjutnya']", top: true },
    { xpath: "//button[contains(@class, 'TUXButton--primary') and .//div[text()='Next']]", top: true }, { text: "Next", top: true }, { text: "Berikutnya", top: true }, { text: "Selanjutnya", top: true }],
  add: [{ xpath: "//*[@role='dialog' or @aria-modal='true' or contains(@class,'TUXModal') or contains(@class,'Modal') or contains(@class,'modal')]//button[normalize-space(.)='Add' or normalize-space(.)='Tambahkan' or normalize-space(.)='Tambah']", top: true },
    { xpath: "//button[contains(@class, 'TUXButton--primary') and .//div[text()='Add']]", top: true }],
  // "Allow your video to be saved for scheduled posting?" after choosing Schedule: Allow.
  scheduleAllow: [{ xpath: "//*[@role='dialog' or @aria-modal='true' or contains(@class,'TUXModal') or contains(@class,'Modal') or contains(@class,'modal')][contains(., 'scheduled posting') or contains(., 'dijadwalkan') or contains(., 'penjadwalan') or contains(., 'terjadwal') or contains(., 'scheduled post')]//button[normalize-space(.)='Allow' or normalize-space(.)='Izinkan']", top: true }],
  // "Show more" in Settings, where the "AI-generated content" switch is.
  showMore: [{ xpath: "//*[(self::div or self::button or self::span) and (normalize-space(.)='Show more' or normalize-space(.)='Tampilkan lebih banyak' or normalize-space(.)='Lihat selengkapnya')]", top: true }],
  // "Labeling AI-generated content" after the switch: Turn on, only in that dialog (the content-checks dialog
  // has its own Turn on above).
  aiLabelTurnOn: [{ xpath: "//*[@role='dialog' or @aria-modal='true' or contains(@class,'TUXModal') or contains(@class,'Modal') or contains(@class,'modal')][contains(., 'AI-generated') or contains(., 'buatan AI') or contains(., 'dibuat AI') or contains(., 'konten AI')][not(contains(., 'automatic content checks')) and not(contains(., 'copyright check'))]//button[normalize-space(.)='Turn on' or normalize-space(.)='Aktifkan' or normalize-space(.)='Nyalakan' or normalize-space(.)='Enable']", top: true }],
  productChip: [{ css: '[data-e2e="anchor_container"] .anchor-tag' }, { css: '[data-e2e="anchor_container"] [class*="anchor-tag"]' },
    { css: '[data-e2e="anchor_container"] [class*="product-item"]' }, { css: '[data-e2e="anchor_container"] [class*="AnchorTag"]' }],
  // The video's cover: "Edit cover" under the preview, the "Upload cover" tab of its dialog, the image field there,
  // and the dialog's Confirm. Read from TikTok Studio as of December 2026; any of it missing keeps TikTok's own cover.
  editCover: [{ xpath: "//*[@data-e2e='cover_container' or contains(@class,'cover-container') or contains(@class,'cover-edit')]//*[self::button or @role='button' or self::div][normalize-space(.)='Edit cover' or normalize-space(.)='Edit sampul' or normalize-space(.)='Ubah sampul']" },
    { text: "Edit cover" }, { text: "Edit sampul" }, { text: "Ubah sampul" }],
  coverDialog: [{ xpath: "//div[(@role='dialog' or @aria-modal='true' or contains(@class,'TUXModal')) and (.//*[contains(., 'Upload cover') or contains(., 'Unggah sampul') or contains(., 'Select cover') or contains(., 'Pilih sampul') or contains(., 'Edit cover') or contains(., 'Edit sampul')])]" }],
  coverUploadTab: [{ xpath: "//div[@role='dialog' or @aria-modal='true' or contains(@class,'TUXModal')]//*[(@role='tab' or self::button or self::div or self::span) and (normalize-space(.)='Upload cover' or normalize-space(.)='Unggah sampul' or normalize-space(.)='Upload image' or normalize-space(.)='Unggah gambar')]" }],
  coverFileInput: [{ css: '[role="dialog"] input[type="file"]', hidden: true }, { css: '[aria-modal="true"] input[type="file"]', hidden: true },
    { css: 'input[type="file"][accept*="image"]', hidden: true }],
  coverConfirm: [{ xpath: "//div[@role='dialog' or @aria-modal='true' or contains(@class,'TUXModal')]//button[normalize-space(.)='Confirm' or normalize-space(.)='Konfirmasi' or normalize-space(.)='Save' or normalize-space(.)='Simpan' or normalize-space(.)='Done' or normalize-space(.)='Selesai']" }],
  coverCancel: [{ xpath: "//div[@role='dialog' or @aria-modal='true' or contains(@class,'TUXModal')]//button[normalize-space(.)='Cancel' or normalize-space(.)='Batal' or @aria-label='Close' or @aria-label='Tutup']" }],
  post: [{ xpath: "//button[@data-e2e='post_video_button']" }, { text: "Schedule" }, { text: "Jadwalkan" }, { text: "Post" }, { text: "Posting" }],
  postNow: [{ xpath: "//button[.//div[text()='Post now']]" }, { text: "Post now" }, { text: "Posting sekarang" }],
  // "When to post": the Schedule choice, then its date and time fields (TikTok Studio's own scheduler).
  scheduleOption: [
    { xpath: "//input[@type='radio' and (@value='schedule' or @value='SCHEDULE')]/ancestor::label[1]" },
    { xpath: "//label[.//input[@type='radio'] and (normalize-space(.)='Schedule' or normalize-space(.)='Jadwalkan' or normalize-space(.)='Jadwal')]" },
    // The label may carry a description next to the word ("Schedule — pick a date and time").
    { xpath: "//label[.//input[@type='radio'] and (starts-with(normalize-space(.),'Schedule') or starts-with(normalize-space(.),'Jadwalkan') or starts-with(normalize-space(.),'Jadwal'))]" },
    { xpath: "//*[@role='radio' and (normalize-space(.)='Schedule' or normalize-space(.)='Jadwalkan' or @aria-label='Schedule' or @aria-label='Jadwalkan')]" },
    { xpath: "//*[contains(@data-e2e,'schedule') and (@role='radio' or @role='switch' or @role='button' or self::label)]" },
    { xpath: "//div[@data-e2e='schedule_container' or contains(@class,'schedule-switch')]//*[@role='switch']" },
    { xpath: "//*[contains(., 'When to post') or contains(., 'Kapan posting') or contains(., 'Waktu posting') or contains(., 'Jadwal posting')]//*[self::label or @role='radio' or @role='switch' or @role='tab'][contains(normalize-space(.), 'Schedule') or contains(normalize-space(.), 'Jadwalkan') or contains(normalize-space(.), 'Jadwal')]" },
    // Never a bare text fallback: it can lift to the main Schedule/Post
    // button (a remembered draft) and pressing it would publish.
    { xpath: "//*[@role='tab' and (normalize-space(.)='Schedule' or normalize-space(.)='Jadwalkan' or @aria-label='Schedule')]" },
    { xpath: "//label[normalize-space(.)='Schedule' or normalize-space(.)='Jadwalkan']" },
  ],
  datePicker: [{ css: 'input[type="date"],input[type="datetime-local"]' }, { xpath: "//div[contains(@class,'date-picker-input')]" }, { xpath: "//input[contains(@class,'date-picker')]" }, { css: '[data-e2e="schedule_date_picker"]' },
    { xpath: "//*[contains(@data-e2e,'schedule') and contains(@data-e2e,'date')]" },
    { xpath: "//*[contains(@class,'DatePicker') or contains(@class,'datePicker')]//input" },
    { xpath: "//input[contains(@placeholder,'date') or contains(@placeholder,'Date') or contains(@placeholder,'tanggal') or contains(@placeholder,'Tanggal') or contains(@aria-label,'date') or contains(@aria-label,'tanggal')]" },
    { xpath: "//input[contains(@placeholder,'YYYY') or contains(@placeholder,'yyyy') or contains(@placeholder,'MM/DD') or contains(@placeholder,'DD/MM')]" }],
  timePicker: [{ css: 'input[type="time"]' }, { xpath: "//div[contains(@class,'time-picker-input')]" }, { xpath: "//input[contains(@class,'time-picker')]" }, { css: '[data-e2e="schedule_time_picker"]' },
    { xpath: "//*[contains(@data-e2e,'schedule') and contains(@data-e2e,'time')]" },
    { xpath: "//*[contains(@class,'TimePicker') or contains(@class,'timePicker')]//input" },
    { xpath: "//input[contains(@placeholder,'time') or contains(@placeholder,'Time') or contains(@placeholder,'waktu') or contains(@placeholder,'Waktu') or contains(@aria-label,'time') or contains(@aria-label,'waktu')]" },
    { xpath: "//input[contains(@placeholder,'HH:MM') or contains(@placeholder,'hh:mm')]" }],
  scheduled: [{ text: "Your video has been scheduled", exact: false }, { text: "Video scheduled", exact: false }, { text: "Video dijadwalkan", exact: false },
    { text: "telah dijadwalkan", exact: false }, { text: "will be scheduled", exact: false }, { text: "scheduled for", exact: false },
    { text: "akan dijadwalkan", exact: false }, { text: "berhasil dijadwalkan", exact: false }],
  posted: [{ xpath: "//div[contains(text(), 'Your video has been uploaded') or contains(text(), 'Video published')]" },
    { text: "Your video has been uploaded", exact: false }, { text: "Video published", exact: false }, { text: "Video telah diunggah", exact: false }, { text: "Video Anda telah diunggah", exact: false }],
});
// Who may watch, as the visibility menu names it.
export const PRIVACY_LABELS = Object.freeze({ public: ["Everyone", "Semua orang", "Publik"], friends: ["Friends", "Teman"], private: ["Only you", "Only me", "Hanya kamu", "Hanya saya"] });

export class PostError extends Error {
  // `retry`: TikTok has certainly not published anything yet (the step failed before Post was pressed).
  // `detail`: what was seen, in words, for the connector's log (e.g. how much of the caption arrived).
  constructor(code, { retry = false, step, detail } = {}) { super(code); this.code = code; this.retry = retry; this.step = step; this.detail = detail; }
}

export const humanDelay = (min, max, rand = Math.random) => Math.round(min + (max - min) * rand());

// The caption as a person would type it: words, the whitespace between them, and hashtags/mentions (after which
// TikTok opens a suggestion list that has to be confirmed).
export function captionTokens(caption) {
  const parts = String(caption ?? "").replace(/\r\n?/g, "\n").split(/(\s+)/).filter(part => part !== "");
  return parts.map(part => /^\s+$/.test(part) ? { space: part } : { word: part, tag: /^[#@]/.test(part) });
}

// Finds the first visible element matching one of the specs, scrolls it into view, marks it and returns where it is.
export const FINDER = `((specs, token) => {
  const norm = t => String(t || '').replace(/\\s+/g, ' ').trim();
  const shown = e => { if (!e || !e.isConnected) return false; const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) !== 0; };
  const byXpath = x => { const out = []; const r = document.evaluate(x, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null); for (let i = 0; i < r.snapshotLength; i++) out.push(r.snapshotItem(i)); return out; };
  const byText = (t, exact) => [...document.querySelectorAll('button,[role=button],[role=option],[role=tab],[role=menuitem],a,label,div,span')]
    .filter(e => { const s = norm(e.innerText); return exact === false ? s.toLowerCase().includes(t.toLowerCase()) : s.toLowerCase() === t.toLowerCase(); })
    .sort((a, b) => norm(a.innerText).length - norm(b.innerText).length || b.querySelectorAll('*').length - a.querySelectorAll('*').length);
  for (const spec of specs) {
    let list = [];
    try { list = spec.xpath ? byXpath(spec.xpath) : spec.css ? [...document.querySelectorAll(spec.css)] : spec.text ? byText(spec.text, spec.exact) : []; } catch { list = []; }
    // spec.top: only an element that is really on top where it would be clicked (not one behind an open popup,
    // e.g. the form's "+ Add" under the product dialog's own "Add").
    const onTop = e => { const r = e.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!hit && (e === hit || e.contains(hit)); };
    const lift = e => spec.text ? (e.closest('button,[role=button],[role=option],[role=tab],[role=menuitem],[role=switch],a,label') || e) : e;
    const found = list.find(e => { if (spec.hidden ? !e.isConnected : !shown(e)) return false; if (!spec.top) return true; lift(e).scrollIntoView({ block: 'center', inline: 'center' }); return onTop(lift(e)); });
    if (!found) continue;
    const target = lift(found);
    if (!spec.hidden) target.scrollIntoView({ block: 'center', inline: 'center' });
    if (token) target.setAttribute('data-asiko-pick', token);
    const r = target.getBoundingClientRect();
    const inputs = target.matches('input') ? [target] : [...target.querySelectorAll('input[type=radio],input[type=checkbox]')];
    // A container holding BOTH choices ("Now" + "Schedule") must not read
    // as checked just because its first radio (Now) is: that made
    // setSchedule skip the Schedule click, the date fields never appeared
    // and every hand-over failed schedule_date (2026-12-19). With several
    // inputs, checked only when the checked one's own label/value is the
    // target's text.
    const inputChecked = inputs.length === 1 ? !!inputs[0].checked
      : inputs.some(input => input.checked && (() => {
          const own = norm((input.closest('label') || {}).innerText || input.getAttribute('aria-label') || input.value || '');
          return own && (norm(target.innerText) === own || own.startsWith(norm(target.innerText)));
        })());
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, text: norm(target.innerText).slice(0, 120),
      checked: target.getAttribute('aria-checked') === 'true' || target.getAttribute('aria-selected') === 'true'
        || target.getAttribute('aria-pressed') === 'true' || target.getAttribute('data-state') === 'checked'
        || target.getAttribute('data-checked') === 'true' || /(^|[-_ ])(checked|selected|active)([-_ ]|$)/i.test(String(target.className || '')) || inputChecked,
      kind: inputs[0] ? inputs[0].type : (target.getAttribute('role') || target.tagName.toLowerCase()),
      disabled: target.disabled === true || target.getAttribute('aria-disabled') === 'true' || target.getAttribute('data-disabled') === 'true' };
  }
  return null;
})`;

// Small CDP client for one tab.
async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { try { ws.close(); } catch {} reject(new PostError("cdp_unreachable", { retry: true })); }, 10_000);
    ws.onopen = () => { clearTimeout(timer); resolve(); };
    ws.onerror = () => { clearTimeout(timer); reject(new PostError("cdp_unreachable", { retry: true })); };
  });
  let next = 1;
  const call = (method, params = {}, timeoutMs = 60_000) => new Promise((ok, fail) => {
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

const KEYS = { Enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" }, Backspace: { key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 },
  Escape: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 } };
const typable = ch => /^[\x20-\x7e]$/.test(ch);

// The page as the posting steps see it. `cdp` is a connected tab; tests pass a fake with the same methods.
export function cdpPage(cdp, { sleep = ms => new Promise(r => setTimeout(r, ms)), rand = Math.random } = {}) {
  let mouse = { x: 200 + rand() * 300, y: 150 + rand() * 200 };
  let picks = 0;
  const evaluate = async expression => {
    const { result, exceptionDetails } = await cdp.call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (exceptionDetails) throw new Error(String(exceptionDetails.exception?.description ?? "page_error").split("\n")[0]);
    return result?.value;
  };
  const key = async (name, extra = {}) => {
    const k = KEYS[name];
    await cdp.call("Input.dispatchKeyEvent", { type: k.text ? "keyDown" : "rawKeyDown", ...k, ...extra });
    await sleep(humanDelay(30, 90, rand));
    await cdp.call("Input.dispatchKeyEvent", { type: "keyUp", key: k.key, code: k.code, windowsVirtualKeyCode: k.windowsVirtualKeyCode, ...extra });
  };
  return {
    sleep, rand, evaluate, now: () => Date.now(),
    find: (specs, mark = false) => evaluate(`${FINDER}(${JSON.stringify(specs)}, ${mark ? JSON.stringify("p" + (++picks)) : "null"})`),
    // Moves the mouse there along a slightly uneven path, then presses and releases like a hand would.
    async clickAt(x, y) {
      const steps = 6 + Math.floor(rand() * 10);
      const from = mouse;
      for (let i = 1; i <= steps; i++) {
        const t = i / steps, ease = t * t * (3 - 2 * t);
        const px = from.x + (x - from.x) * ease + (i < steps ? (rand() - 0.5) * 3 : 0);
        const py = from.y + (y - from.y) * ease + (i < steps ? (rand() - 0.5) * 3 : 0);
        await cdp.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: px, y: py });
        await sleep(humanDelay(8, 25, rand));
      }
      mouse = { x, y };
      await sleep(humanDelay(60, 180, rand));
      await cdp.call("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
      await sleep(humanDelay(40, 120, rand));
      await cdp.call("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
    },
    press: name => key(name),
    async selectAll() {
      await cdp.call("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17, modifiers: 2 });
      await cdp.call("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2, commands: ["selectAll"] });
      await cdp.call("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
      await cdp.call("Input.dispatchKeyEvent", { type: "keyUp", key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17 });
    },
    // A whole piece of text at once, as a paste would put it (no key events per letter).
    insertText: text => cdp.call("Input.insertText", { text }),
    async typeChar(ch) {
      if (ch === "\n") return key("Enter");
      if (!typable(ch)) return cdp.call("Input.insertText", { text: ch });
      await cdp.call("Input.dispatchKeyEvent", { type: "keyDown", key: ch, text: ch, unmodifiedText: ch });
      await cdp.call("Input.dispatchKeyEvent", { type: "keyUp", key: ch });
    },
    async setFile(specs, path) {
      await cdp.call("DOM.enable");
      const { root } = await cdp.call("DOM.getDocument", { depth: 0 });
      for (const spec of specs) {
        if (!spec.css) continue;
        const { nodeId } = await cdp.call("DOM.querySelector", { nodeId: root.nodeId, selector: spec.css }).catch(() => ({ nodeId: 0 }));
        if (!nodeId) continue;
        await cdp.call("DOM.setFileInputFiles", { nodeId, files: [path] });
        return true;
      }
      return false;
    },
    async screenshot() { const { data } = await cdp.call("Page.captureScreenshot", { format: "png" }, 20_000); return Buffer.from(data, "base64"); },
    async goto(url) { await cdp.call("Page.navigate", { url }); },
    url: () => evaluate("location.href"),
  };
}

// ---------- the steps (page = cdpPage(...) or a test fake) ----------

const clock = page => (page.now ? page.now() : Date.now());
// Overall post deadline: every step is individually bounded, but their
// sum on a slow VPS (processing + cover + product + schedule + adapt
// lookups) could hold the account's only posting lease for most of an
// hour while later videos queue behind it (2026-12-19 Mukena). Before
// Post/Schedule is pressed a deadline overrun is a safe pre-Post retry;
// after the press the confirm loop's own bound decides (uncertain).
export const POST_DEADLINE_MS = 18 * 60_000;
export function checkPostDeadline(page, step) {
  if (page.deadlineAt && clock(page) > page.deadlineAt)
    throw new PostError("post_timeout", { retry: true, step });
}
async function waitFor(page, specs, { timeoutMs, step, every = 1000, retry = true }) {
  checkPostDeadline(page, step);
  const until = Math.min(clock(page) + timeoutMs, page.deadlineAt ?? Infinity);
  // Ways learned earlier for this step (see ADAPT) are tried after the built-in ones.
  const list = page.learned?.[step]?.length ? [...specs, ...page.learned[step]] : specs;
  for (;;) {
    const found = await page.find(list, true).catch(() => null);
    if (found) return found;
    // A popup that arrived mid-wait (TikTok tours/announcements) is
    // dismissed safely instead of letting the step time out behind it.
    await sweepPopups(page, 1).catch(() => 0);
    if (clock(page) >= until) {
      checkPostDeadline(page, step);
      const adapted = page.adapt && ADAPT[step] ? await page.adapt(step).catch(() => null) : null;
      if (adapted) return adapted;
      throw new PostError("ui_changed_" + step, { retry, step });
    }
    await page.sleep(every);
  }
}

// ADAPTING TO A CHANGED PAGE. When TikTok Studio moves or renames one of these elements and none of the ways above
// finds it, the connector asks Gemini (through the Asiko server) where it is on a screenshot of the page. The answer
// is never clicked on trust: the element at that point must be of the expected kind and carry one of the expected
// labels (the Post button must read exactly Post/Schedule/...), or the step fails as before. A way to find it again
// is kept (`learned`), so the next post finds it at once, and the owner is told on the Beranda.
// `labels`: the element's text must equal one of them (`loose`: contain one). `kind`: button, editable, input, select.
export const ADAPT = Object.freeze({
  caption: { want: "the large text box where the video's caption (description) is typed", kind: "editable", labels: [] },
  privacy: { want: "the drop-down that chooses who can watch this video", kind: "select", loose: true,
    labels: [...PRIVACY_LABELS.public, ...PRIVACY_LABELS.friends, ...PRIVACY_LABELS.private] },
  add_link: { want: "the button that adds a product link (in the 'Add link' part of the form)", kind: "button", loose: true, labels: ["Add", "Tambahkan", "Tambah"] },
  product_search: { want: "the search box inside the open product dialog or drawer where a product name or product ID is typed to find the product", kind: "input", dialog: true, labels: [], inputHints: ["search", "cari", "product", "produk", "nama", "name", "keyword", "kata kunci"] },
  product_next: { want: "the Next button of the open product dialog", kind: "button", dialog: true, labels: ["Next", "Berikutnya", "Selanjutnya"] },
  product_add: { want: "the Add button of the open product dialog", kind: "button", dialog: true, labels: ["Add", "Tambahkan", "Tambah"] },
  schedule_option: { want: "the 'Schedule' choice under 'When to post'", kind: "choice", loose: true, labels: ["Schedule", "Jadwalkan", "Jadwal"] },
  schedule_date: { want: "the date field under 'When to post' that opens the calendar for the scheduled post (it shows a date)", kind: "field", labels: [] },
  schedule_time: { want: "the time field under 'When to post' that opens the hour/minute list for the scheduled post (it shows a time)", kind: "field", labels: [] },
  post: { want: "the main red button at the bottom of the form that posts or schedules the video", kind: "button",
    labels: ["Post", "Posting", "Publish", "Unggah", "Schedule", "Jadwalkan"] },
});
// The element at (x, y) checked against a rule of ADAPT: { x, y, w, h, text, disabled, spec } or null. `spec` finds
// it again next time (its data-e2e, else its exact label, else its placeholder).
export const ELEMENT_AT = `((x, y, rule) => {
  const norm = t => String(t || '').replace(/\\s+/g, ' ').trim();
  const hit = document.elementFromPoint(x, y);
  if (!hit) return null;
  const inDialog = e => !!e.closest('[role=dialog],[aria-modal=true],[class*=Modal],[class*=modal],[class*=drawer],[class*=Drawer],[class*=panel],[class*=Panel]');
  let e = null;
  if (rule.kind === 'editable') e = hit.closest('[contenteditable=true]') || hit.querySelector('[contenteditable=true]');
  else if (rule.kind === 'input') e = hit.closest('input,textarea') || hit.querySelector('input:not([type=hidden]),textarea');
  else if (rule.kind === 'select') e = hit.closest('[role=combobox],select,[class*=select],[class*=Select]');
  else if (rule.kind === 'choice') e = hit.closest('label,[role=radio],[role=switch],[role=tab],button,[role=button]');
  else if (rule.kind === 'field') e = hit.closest('input,select,a,label,[role=combobox],[role=textbox],[role=button],[tabindex],button,[class*=picker],[class*=Picker]')
    || hit.querySelector('input:not([type=hidden]):not([type=radio]):not([type=checkbox])')
    || (getComputedStyle(hit).cursor === 'pointer' ? hit : null);
  else e = hit.closest('button,[role=button]');
  if (!e) return null;
  if (rule.dialog && !inDialog(e)) return null;
  const text = norm(e.innerText || e.value || e.getAttribute('aria-label') || '');
  const low = text.toLowerCase();
  // An input rule with hints (the product search box) must look like one:
  // placeholder/aria-label/name/id/data-e2e mentions searching or the
  // product, so Gemini pointing at the caption or the schedule field is
  // refused instead of typed into.
  if (rule.inputHints && rule.inputHints.length) {
    const shape = [e.placeholder, e.getAttribute('aria-label'), e.getAttribute('name'), e.id,
      e.getAttribute('data-e2e'), e.getAttribute('role'), e.type].filter(Boolean).join(' ').toLowerCase();
    if (!rule.inputHints.some(h => shape.includes(h))) return null;
    if (/caption|deskripsi|description|hashtag|schedule|jadwal|tanggal/.test(shape)) return null;
  }
  if (rule.labels.length && !rule.labels.some(l => rule.loose ? low.includes(l.toLowerCase()) : low === l.toLowerCase())) return null;
  const r = e.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  if (!top || !(e === top || e.contains(top))) return null;
  const quote = t => t.includes("'") ? null : "'" + t + "'";
  const e2e = e.getAttribute('data-e2e');
  let spec = null;
  if (e2e && quote(e2e)) spec = { xpath: '//*[@data-e2e=' + quote(e2e) + ']' };
  else if ((rule.kind === 'input' || rule.kind === 'field') && e.placeholder && quote(e.placeholder)) spec = { xpath: '//input[@placeholder=' + quote(e.placeholder) + ']' };
  else if (e.getAttribute('aria-label') && quote(e.getAttribute('aria-label'))) spec = { xpath: '//*[@aria-label=' + quote(e.getAttribute('aria-label')) + ']' };
  else if (text && text.length <= 40 && quote(text) && rule.kind !== 'editable' && rule.kind !== 'field') {
    const tag = e.tagName.toLowerCase() === 'button' ? 'button' : e.getAttribute('role') ? '*[@role=' + quote(e.getAttribute('role')) + ']' : e.tagName.toLowerCase();
    spec = { xpath: (rule.dialog ? "//*[@role='dialog' or @aria-modal='true' or contains(@class,'Modal') or contains(@class,'modal')]" : '') + '//' + tag + '[normalize-space(.)=' + quote(text) + ']', top: true };
  }
  e.scrollIntoView({ block: 'center', inline: 'center' });
  const c = e.getBoundingClientRect();
  return { x: c.left + c.width / 2, y: c.top + c.height / 2, w: c.width, h: c.height, text: text.slice(0, 120), spec,
    kind: e.tagName.toLowerCase() === 'button' ? 'button' : e.getAttribute('role') || e.tagName.toLowerCase(),
    checked: e.checked === true || e.getAttribute('aria-checked') === 'true' || e.getAttribute('aria-selected') === 'true'
      || !!e.querySelector?.('input[type=radio]:checked,input[type=checkbox]:checked'),
    disabled: e.disabled === true || e.getAttribute('aria-disabled') === 'true' || e.getAttribute('data-disabled') === 'true' };
})`;
// Gives `page` its `adapt(step)`: screenshot → locate (Gemini, on the server) → ELEMENT_AT check. `locate` answers
// { box: [ymin, xmin, ymax, xmax] } on a 0-1000 scale (Gemini's own) or null. `onAdapt` hears every result.

// ---------- opened-video proof (owner order 2026-12-20) ----------
// A status label is not proof. The connector must find the Studio row whose
// caption matches THIS post (never the first /video/ link on the page),
// open that video, and read back account + caption + product/yellow basket
// + AI label from the opened page. Anything unreadable is uncertain, never
// a blind repost.
export const normProofText = value => String(value ?? "").toLowerCase().replace(/\s+/g, " ").trim();
export function captionNeedle(caption) {
  const first = String(caption ?? "").split(/\n/)[0].replace(/#\S+/g, " ").replace(/\s+/g, " ").trim();
  return first.slice(0, 80);
}
export function presenceInText(text, needle) {
  const hay = normProofText(text), pin = normProofText(needle);
  if (!pin || pin.length < 12) return false;
  if (hay.includes(pin)) return true;
  const words = pin.split(" ").slice(0, 10).join(" ");
  return words.length >= 12 && hay.includes(words);
}
export function matchingVideoHref(rows, caption, username) {
  const needle = captionNeedle(caption);
  const matches = (Array.isArray(rows) ? rows : []).filter(row =>
    typeof row?.href === "string" && /^https:\/\/www\.tiktok\.com\/@[\w.]+\/video\/\d+/.test(row.href)
    && (!username || row.href.toLowerCase().includes("/@" + String(username).toLowerCase() + "/"))
    && presenceInText(row.text, needle));
  const hrefs = [...new Set(matches.map(row => row.href.split(/[?#]/)[0]))];
  return hrefs.length === 1 ? hrefs[0] : undefined;
}
export function proofFromOpened({ url, username, caption, product, text, hrefs, studioText } = {}) {
  const clean = typeof url === "string" ? url.split(/[?#]/)[0] : "";
  const account = /^https:\/\/www\.tiktok\.com\/@([\w.]+)\/video\/\d+$/.exec(clean)?.[1];
  const hay = normProofText(text);
  const productName = normProofText(product?.name);
  const productWords = productName.split(" ").filter(word => word.length > 2).slice(0, 4);
  const productVerified = !(product?.id || product?.name) ? true
    : (!!product?.id && (hay.includes(String(product.id)) || (Array.isArray(hrefs) && hrefs.some(href => String(href).includes(String(product.id))))))
      || (productWords.length > 0 && productWords.every(word => hay.includes(word))
        && /keranjang|shop|produk|product|beli|buy|checkout/.test(hay));
  return {
    url: account ? clean : undefined,
    accountVerified: !!account && (!username || account.toLowerCase() === String(username).toLowerCase()),
    captionVerified: presenceInText(text, captionNeedle(caption)),
    productVerified,
    aiLabelVerified: /ai-generated|generated by ai|dibuat (dengan|oleh) ai|konten (buatan|yang (dibuat|dihasilkan)( oleh)?) ai|label ai|ai label/.test(hay),
    // Content check is an upload-time switch; Studio's content row is
    // the only place its result can be read back after the fact.
    contentCheckVerified: /(content check|pengecekan konten|pemeriksaan konten|cek konten)[^.]{0,60}(passed|complete|lolos|selesai|no issues|tidak ada masalah)/.test(normProofText(studioText))
  };
}
export const proofComplete = proof => !!proof?.url && proof.accountVerified && proof.captionVerified
  && proof.productVerified && proof.aiLabelVerified;
// Rows of the Studio content/scheduled list: each video link with the text
// of its row/card, so the link is chosen by caption, not DOM order.
export const READ_CONTENT_ROWS = `(() => [...document.querySelectorAll('a[href*="/video/"]')].map(a => {
  let row = a;
  for (let i = 0; i < 6 && row.parentElement; i++) { row = row.parentElement; if ((row.innerText || '').length > 40) break; }
  return { href: a.href, text: (row.innerText || a.innerText || '').slice(0, 600) };
}))()`;
export const READ_OPENED_POST = `(() => ({ url: location.href,
  text: (document.body ? document.body.innerText : '').slice(0, 12000),
  hrefs: [...document.querySelectorAll('a[href]')].map(a => a.href).slice(0, 200) }))()`;
async function openAndVerifyProof(page, { username, caption, product }) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const rows = await page.evaluate(READ_CONTENT_ROWS).catch(() => null);
    const href = matchingVideoHref(rows, caption, username);
    const studioText = href ? (rows ?? []).find(row => typeof row?.href === "string"
      && row.href.split(/[?#]/)[0] === href)?.text ?? "" : "";
    if (href) {
      if (page.goto) await page.goto(href); else await page.evaluate(`location.href = ${JSON.stringify(href)}`);
      for (let i = 0; i < 10; i++) {
        await page.sleep(1500);
        const opened = await page.evaluate(READ_OPENED_POST).catch(() => null);
        if (opened?.text && opened.text.length > 80) {
          const proof = proofFromOpened({ ...opened, username, caption, product, studioText });
          if (proofComplete(proof)) return proof;
          if (i === 9) return proof;
        }
      }
      return proofFromOpened({ url: href, username, caption, product, text: "", hrefs: [], studioText });
    }
    await page.sleep(3000);
    if (page.goto && attempt === 2) await page.goto(CONTENT_URL).catch(() => {});
  }
  return undefined;
}

/**
 * @param {any} page
 * @param {{ locate: (request: { step: string, want: string, labels: string[], image: Buffer }) => Promise<any>, learned?: Record<string, any[]>, onAdapt?: (result: { step: string, ok: boolean, text?: string, spec: any, reason?: string }) => unknown }} options
 */
export function adaptable(page, { locate, learned = {}, onAdapt = () => {} }) {
  page.learned = learned;
  page.adapt = async step => {
    const rule = ADAPT[step];
    const view = await page.evaluate("({ w: innerWidth, h: innerHeight })").catch(() => null);
    const image = await page.screenshot().catch(() => null);
    if (!rule) return null;
    const answer = view?.w && image?.length ? await locate({ step, want: rule.want, labels: rule.labels, image }).catch(() => null) : { reason: "no_screenshot" };
    const box = Array.isArray(answer?.box) && answer.box.length === 4 && answer.box.every(n => Number.isFinite(n) && n >= 0 && n <= 1000) ? answer.box : null;
    const found = box ? await page.evaluate(`${ELEMENT_AT}(${(box[1] + box[3]) / 2000 * view.w}, ${(box[0] + box[2]) / 2000 * view.h}, ${JSON.stringify(rule)})`).catch(() => null) : null;
    // Candidate only: a learned selector is stored (server + local) only
    // after the step's whole outcome is verified, never on sight.
    if (found?.spec) page.learnCandidate = { step, spec: found.spec, via: found.text ?? null, source: "adapt" };
    await onAdapt({ step, ok: !!found, text: found?.text, spec: found?.spec ?? null, reason: found ? undefined : box ? "not_verified" : answer?.reason ?? "not_found" });
    return found;
  };
  return page;
}
async function clickFound(page, found) {
  await page.clickAt(found.x + (page.rand() - 0.5) * Math.min(found.w * 0.4, 16), found.y + (page.rand() - 0.5) * Math.min(found.h * 0.4, 8));
}
async function click(page, specs, options) { const found = await waitFor(page, specs, options); await clickFound(page, found); return found; }
async function clickIfVisible(page, specs, timeoutMs = 3000) {
  const until = clock(page) + timeoutMs;
  for (;;) {
    const found = await page.find(specs, true).catch(() => null);
    if (found) { await clickFound(page, found); return true; }
    if (clock(page) >= until) return false;
    await page.sleep(500);
  }
}
const pause = (page, min, max) => page.sleep(humanDelay(min, max, page.rand));

export const CHECK_LOGIN = `(() => /\\/login/.test(location.pathname) || !!document.querySelector('[data-e2e=top-login-button]'))()`;
export const CHECK_CAPTCHA = `(() => { const t = (document.body && document.body.innerText || '').toLowerCase();
  return !!document.querySelector('#captcha-verify-container,.captcha_verify_container,[id*=captcha_container],[class*=captcha-verify]')
    || [...document.querySelectorAll('iframe')].some(f => /captcha|verify/.test(f.src || ''))
    || /drag the slider|verify to continue|geser untuk|selesaikan verifikasi/.test(t); })()`;
export const CHECK_RATE_LIMIT = `(() => /exceeded the frequency|posting quota|newbie period|too many|terlalu sering|batas posting/.test((document.body && document.body.innerText || '').toLowerCase()))()`;

async function guard(page, step) {
  if (await page.evaluate(CHECK_LOGIN).catch(() => false)) throw new PostError("tiktok_login_required", { step });
  if (await page.evaluate(CHECK_CAPTCHA).catch(() => false)) throw new PostError("captcha", { step });
}

// A popup TikTok put over the form (new-feature tour, announcement, cookie
// or "what's new" dialog): the safe dismiss button, if any. Labels are the
// same allow-list as connector/ui-watch.mjs safePopupLabel — never Post,
// Schedule, Delete, Discard, Allow, Turn on, Confirm or anything that
// publishes/pays/accepts. Unknown popups are left alone and the step that
// they block fails honestly (retry + adapt), never a blind click.
export const POPUP_SWEEP = `(() => {
  const norm = t => String(t || '').replace(/\\s+/g, ' ').trim();
  const shown = e => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) !== 0; };
  const safe = /^(got it|mengerti|not now|lain kali|skip|lewati|close|tutup|dismiss|ok|oke|no thanks|tidak, terima kasih|maybe later|nanti saja|remind me later|ingatkan nanti)$/i;
  const dialogs = [...document.querySelectorAll('[role=dialog],[aria-modal=true],[class*=Modal],[class*=modal],[class*=popup],[class*=Popup],[class*=tour],[class*=Tour]')].filter(shown);
  for (const dialog of dialogs) {
    const buttons = [...dialog.querySelectorAll('button,[role=button]')].filter(shown);
    const hit = buttons.find(e => safe.test(norm(e.getAttribute('aria-label') || e.innerText)));
    if (!hit) continue;
    hit.scrollIntoView({ block: 'center' });
    const r = hit.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (!top || !(hit === top || hit.contains(top))) continue;
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, text: norm(hit.innerText || hit.getAttribute('aria-label')) };
  }
  return null;
})`;
export async function sweepPopups(page, max = 4) {
  let closed = 0;
  for (let i = 0; i < max; i++) {
    const found = await page.evaluate(POPUP_SWEEP).catch(() => null);
    if (!found || !Number.isFinite(found.x)) break;
    await clickFound(page, found);
    closed++;
    await pause(page, 500, 1000);
  }
  return closed;
}

export const READ_CAPTION = `(() => { const list = [...document.querySelectorAll('[data-e2e="caption_container"] [contenteditable="true"]')];
  const e = list.sort((a, b) => (b.innerText || '').length - (a.innerText || '').length)[0]; return e ? e.innerText : ''; })()`;
// Focus the caption editor and put the caret at its end; true only when the editor really holds focus. The
// line-by-line fallback used to insert into whatever had focus after TikTok re-rendered the form mid-upload,
// so only the first line (36 of 361 chars, Jas Hujan 2026-12-19) ever arrived.
export const FOCUS_CAPTION = `(() => { const list = [...document.querySelectorAll('[data-e2e="caption_container"] [contenteditable="true"]')];
  const e = list.sort((a, b) => (b.innerText || '').length - (a.innerText || '').length)[0]; if (!e) return false;
  e.scrollIntoView({ block: 'center' }); e.focus();
  const sel = getSelection(); sel.selectAllChildren(e); sel.collapseToEnd();
  return document.activeElement === e || e.contains(document.activeElement); })()`;
// Types the caption into the editor and checks that it arrived. A long caption typed key by key can lose letters
// (TikTok moves the focus while it finishes the upload, seen 2026-12-06 with a 500-letter caption): then the box is
// cleared and the caption is put in line by line at once, and checked again.
// How much of the caption must be readable in the editor before Post:
// content, not just length. Grapheme length within 90%..105% (a family
// emoji or combining accent counts once), at least 90% of the wanted
// words present, every hashtag/mention present, and word order mostly
// preserved (LCS >= 85%) — a wrong text of the same length, a missing
// hashtag/CTA, or a rearranged caption must be retyped, never posted.
export const captionCharCount = value => {
  const text = String(value ?? "").replace(/\s+/g, "");
  try {
    return [...new Intl.Segmenter("id", { granularity: "grapheme" }).segment(text)].length;
  } catch { return [...text].length; }
};
const captionWords = text => String(text ?? "").toLowerCase()
  .normalize("NFC").match(/#[\p{L}\p{N}_]+|@[\p{L}\p{N}._]+|[\p{L}\p{N}]+/gu) ?? [];
// Words that decide the caption's meaning: negation, prices/numbers
// (digits and spelled-out), and the call to action. Losing "tidak" or
// changing 15000 to 99000 must fail even inside the 90% word tolerance.
const CAPTION_MANDATORY = new Set([
  "tidak", "bukan", "jangan", "belum", "tanpa", "nggak", "ngga", "gak",
  "enggak", "ndak", "ora", "mboten", "no", "not", "never",
  "satu", "dua", "tiga", "empat", "lima", "enam", "tujuh", "delapan",
  "sembilan", "sepuluh", "sebelas", "belas", "puluh", "ratus", "seratus",
  "ribu", "seribu", "juta", "sejuta", "miliar", "rp", "rupiah", "gratis",
  "beli", "order", "pesan", "checkout", "klik", "keranjang", "promo",
  "diskon", "sale",
]);
const captionMandatory = words => {
  const counts = new Map();
  for (const word of words) {
    if (CAPTION_MANDATORY.has(word) || /\d/.test(word))
      counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  return counts;
};
export function captionMatches(gotText, wantText) {
  const want = captionCharCount(wantText);
  const got = captionCharCount(gotText);
  if (!want) return got === 0;
  if (got < Math.ceil(want * 0.9) ||
      got > want + Math.max(5, Math.ceil(want * 0.05))) return false;
  const wantWords = captionWords(wantText);
  const gotWords = captionWords(gotText);
  const wantMandatory = captionMandatory(wantWords);
  const gotMandatory = captionMandatory(gotWords);
  if (wantMandatory.size !== gotMandatory.size) return false;
  for (const [word, count] of wantMandatory)
    if (gotMandatory.get(word) !== count) return false;
  if (!wantWords.length) return true;
  const counts = new Map();
  for (const word of gotWords) counts.set(word, (counts.get(word) ?? 0) + 1);
  let present = 0;
  for (const word of wantWords) {
    const left = counts.get(word) ?? 0;
    if (left > 0) { present++; counts.set(word, left - 1); }
    else if (word.startsWith("#") || word.startsWith("@")) return false;
  }
  if (present / wantWords.length < 0.9) return false;
  const a = wantWords.slice(0, 400), b = gotWords.slice(0, 400);
  let previous = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const row = [0];
    for (let j = 1; j <= b.length; j++) {
      row[j] = a[i - 1] === b[j - 1] ? previous[j - 1] + 1
        : Math.max(previous[j], row[j - 1]);
    }
    previous = row;
  }
  return previous[b.length] / a.length >= 0.85;
}
export function captionArrived(got, want, gotText, wantText) {
  if (gotText !== undefined && wantText !== undefined)
    return captionMatches(gotText, wantText);
  if (!want) return got === 0;
  return got >= Math.ceil(want * 0.9) && got <= want + Math.max(5, Math.ceil(want * 0.05));
}

export async function typeCaption(page, caption) {
  const want = captionCharCount(caption);
  const arrivedText = async () => {
    const text = await page.evaluate(READ_CAPTION).catch(() => "");
    return typeof text === "string" ? text : "";
  };
  const focused = async () => await page.evaluate(FOCUS_CAPTION).catch(() => false) === true;
  await typeByKeys(page, caption);
  if (captionMatches(await arrivedText(), caption)) return;
  // Fallback, up to two rounds: clear, then put the caption in line by line, re-focusing before every line and
  // checking the text actually grew; a line that did not land is retried once after a fresh click+focus.
  for (let round = 0; round < 2; round++) {
    await click(page, SELECTORS.caption, { timeoutMs: 30_000, step: "caption" });
    await page.sleep(humanDelay(300, 700, page.rand));
    await focused();
    await page.selectAll();
    await page.press("Backspace");
    await page.sleep(humanDelay(300, 600, page.rand));
    const lines = String(caption ?? "").replace(/\r\n?/g, "\n").split("\n");
    for (const [index, line] of lines.entries()) {
      for (let attempt = 0; attempt < 2; attempt++) {
        const before = captionCharCount(await arrivedText());
        if (!await focused()) { await click(page, SELECTORS.caption, { timeoutMs: 15_000, step: "caption" }); await focused(); }
        if (index && attempt === 0) await page.press("Enter");
        if (line) { if (page.insertText) await page.insertText(line); else for (const ch of line) await page.typeChar(ch); }
        await page.sleep(humanDelay(200, 400, page.rand));
        if (!line || captionCharCount(await arrivedText()) > before) break;
      }
    }
    await page.typeChar(" ");
    await page.sleep(600);
    if (await page.find(SELECTORS.mentionBox).catch(() => null)) await page.press("Escape");
    if (captionMatches(await arrivedText(), caption)) return;
  }
  const got = captionCharCount(await arrivedText());
  throw new PostError("caption_not_set", { retry: true, step: "caption", detail: `caption terbaca ${got} dari ${want} karakter` });
}
async function typeByKeys(page, caption) {
  await click(page, SELECTORS.caption, { timeoutMs: 30_000, step: "caption" });
  await page.sleep(humanDelay(300, 700, page.rand));
  await page.selectAll();
  await page.press("Backspace");
  await page.sleep(humanDelay(300, 600, page.rand));
  // After a hashtag the space that closes it is typed already.
  let spaced = false;
  for (const token of captionTokens(caption)) {
    if (token.space) {
      const space = spaced && token.space.startsWith(" ") ? token.space.slice(1) : token.space;
      spaced = false;
      for (const ch of space) { await page.typeChar(ch === "\n" ? "\n" : " "); await page.sleep(humanDelay(40, 120, page.rand)); }
      continue;
    }
    for (const ch of token.word) { await page.typeChar(ch); await page.sleep(humanDelay(20, 70, page.rand)); }
    if (token.tag) {
      // TikTok opens its hashtag/mention list; Enter takes the typed tag as it is offered at the top.
      await page.typeChar(" ");
      await page.sleep(600);
      if (await page.find(SELECTORS.mentionBox).catch(() => null)) await page.press("Enter");
      await page.sleep(300);
      spaced = true;
    } else if (page.rand() < 0.08) await page.sleep(humanDelay(250, 900, page.rand));
  }
}

export async function setPrivacy(page, privacy) {
  const labels = PRIVACY_LABELS[privacy] ?? PRIVACY_LABELS.public;
  const box = await click(page, SELECTORS.visibility, { timeoutMs: 15_000, step: "privacy" });
  if (labels.some(label => box.text?.toLowerCase() === label.toLowerCase())) { await page.press("Escape"); return; }
  await pause(page, 900, 1500);
  await click(page, labels.flatMap(label => [{ xpath: `//div[@role='option' and contains(., '${label}')]` }, { text: label }]), { timeoutMs: 10_000, step: "privacy_option" });
  await pause(page, 600, 1000);
}


// THE PRODUCT SEARCH BOX, BY CONTEXT (2026-12-25: this step broke posting
// again after earlier fixes, because every way to find it keyed on the
// placeholder wording "Search products"/"Cari produk" inside a
// role=dialog). TikTok renames that wording and moves the panel (dialog ->
// drawer) without changing what the box IS: the one text field in the
// add-product panel where a product name/ID is typed. So candidates are
// scored by every signal at once — placeholder, aria-label, name, id,
// data-e2e, role, type, its visible <label>, and being inside a panel that
// talks about adding/picking a product — and the caption, schedule and
// product-title fields are actively refused. A wording change alone can
// no longer stop posting; only a panel with no recognisable field at all
// fails, and then PRODUCT_UI_SNAPSHOT records what WAS visible.
export const PRODUCT_SEARCH_BOX = `(() => {
  const norm = t => String(t || '').replace(/\\s+/g, ' ').trim();
  const shown = e => { if (!e || !e.isConnected && e.parentElement === undefined) return false;
    const r = e.getBoundingClientRect(); const st = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) !== 0; };
  const labels = [...document.querySelectorAll('label')];
  const labelOf = e => norm((e.id && (labels.find(l => l.htmlFor === e.id) || {}).innerText)
    || (e.closest && e.closest('label') ? e.closest('label').innerText : ''));
  const ancestors = e => { const out = []; let n = e.parentElement;
    for (let i = 0; i < 8 && n; i++, n = n.parentElement) out.push(n); return out; };
  // Panel context, not wording (2026-12-25 live: the panel was a sheet
  // with a generic placeholder and no product wording, so a wording-only
  // score failed while the box sat in plain sight). This finder only runs
  // right after "Add link" was clicked, so the one eligible text field
  // inside an open panel/drawer/sheet IS the product search box whatever
  // its placeholder says; a generic field in the plain form (no panel)
  // still scores nothing.
  const inProductPanel = e => ancestors(e).some(n => {
    const cls = String(n.className || '');
    if (n.getAttribute && (n.getAttribute('role') === 'dialog' || n.getAttribute('role') === 'alertdialog'
      || n.getAttribute('aria-modal') === 'true'
      || /modal|drawer|panel|sheet|overlay|popover|dialog/i.test(cls))) return true;
    const text = norm(n.innerText);
    return text.length > 0 && text.length < 3000
      && /add product|tambahkan produk|tambah produk|pilih produk|select product|showcase|etalase|tautan produk|product links/i.test(text);
  });
  const candidates = [...document.querySelectorAll('input,textarea,[contenteditable="true"],[role="searchbox"],[role="textbox"],[role="combobox"]')]
    .filter(e => shown(e) && !e.disabled && !e.readOnly
      && !/hidden|file|radio|checkbox|password|date|time|submit|button|image|range|color/i.test(e.type || '')
      && !ancestors(e).some(n => n.getAttribute && n.getAttribute('data-e2e') === 'caption_container'));
  // Eligible fields first (caption/schedule/display-name refused), so a
  // refused field in the same panel cannot steal the "only field" bonus.
  const eligible = [];
  for (const e of candidates) {
    const shape = norm([e.placeholder, e.getAttribute && e.getAttribute('aria-label'), e.name, e.id,
      e.getAttribute && e.getAttribute('data-e2e'), e.getAttribute && e.getAttribute('role'),
      e.type, e.className, labelOf(e)].filter(Boolean).join(' ')).toLowerCase();
    if (/caption|deskripsi|description|hashtag|mention/.test(shape)) continue;
    if (/schedule|jadwal|tanggal|date|time|waktu|jam posting/.test(shape)) continue;
    if (/ditampilkan|display name|shown on|nama yang tampil/.test(shape)) continue;
    eligible.push({ e, shape, inPanel: inProductPanel(e) });
  }
  const inPanel = eligible.filter(item => item.inPanel);
  let best = null; let runnerUp = null;
  for (const item of eligible) {
    const { e, shape } = item;
    let score = 0;
    if (/search|cari/.test(shape)) score += 50;
    if (/product|produk/.test(shape)) score += 40;
    if (/nama|name|keyword|kata kunci|id produk|product id/.test(shape)) score += 25;
    if ((e.type || '') === 'search' || (e.getAttribute && e.getAttribute('role') === 'searchbox')) score += 15;
    if (item.inPanel) score += 30;
    // The only eligible text field in the open panel: strong on context
    // alone, generic placeholder ("Ketik di sini") included.
    if (inPanel.length === 1 && inPanel[0] === item) score += 45;
    const entry = { e, score, shape, inPanel: item.inPanel };
    if (!best || score > best.score) { runnerUp = best; best = entry; }
    else if (!runnerUp || score > runnerUp.score) runnerUp = entry;
  }
  if (!best) return null;
  const viaOf = e => norm(e.placeholder || (e.getAttribute && e.getAttribute('aria-label')) || labelOf(e)
    || (e.getAttribute && e.getAttribute('role')) || e.type || 'kolom produk').slice(0, 60);
  // Ambiguous: a second, different field is nearly as convincing — two
  // generic fields in the same open panel included. Clicking either
  // could type the product into the wrong box, so the caller stops
  // safely with a diagnosis instead of guessing.
  if (runnerUp && best.score - runnerUp.score < 10
    && (runnerUp.score >= 40 || (best.inPanel && runnerUp.inPanel && runnerUp.score >= 30)))
    return { ambiguous: true, score: best.score, runnerUp: runnerUp.score,
      via: viaOf(best.e), runnerVia: viaOf(runnerUp.e) };
  if (best.score < 40) return null;
  const e = best.e;
  e.scrollIntoView({ block: 'center', inline: 'center' });
  const r = e.getBoundingClientRect();
  const via = viaOf(e);
  // A reusable way to find this exact box next time (the learned
  // selector): its placeholder, else aria-label, else data-e2e. Only
  // stored by the caller AFTER the whole attach is verified.
  const quote = t => t && !t.includes("'") ? "'" + t + "'" : null;
  const spec = e.placeholder && quote(e.placeholder) ? { xpath: '//input[@placeholder=' + quote(e.placeholder) + ']' }
    : e.getAttribute && e.getAttribute('aria-label') && quote(e.getAttribute('aria-label'))
      ? { xpath: '//*[@aria-label=' + quote(e.getAttribute('aria-label')) + ']' }
    : e.getAttribute && e.getAttribute('data-e2e') && quote(e.getAttribute('data-e2e'))
      ? { xpath: '//*[@data-e2e=' + quote(e.getAttribute('data-e2e')) + ']' } : null;
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, text: via, via, score: best.score, spec, disabled: false };
})`;

// SAFE DIAGNOSIS when the product panel is not recognised: the visible
// button/input/heading WORDS only — never typed values, never cookies or
// session data — so the next fix reads what TikTok actually showed instead
// of guessing. Long digit runs (product/account IDs) and e-mails are
// masked in-page before anything leaves it.
export const PRODUCT_UI_SNAPSHOT = `(() => {
  const clean = t => String(t || '').replace(/\\s+/g, ' ').trim()
    .replace(/[\\w.+-]+@[\\w-]+(\\.[\\w-]+)+/g, '[email]').replace(/\\d{9,}/g, '[angka]').slice(0, 60);
  const shown = e => { const r = e.getBoundingClientRect(); const st = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none'; };
  const buttons = [...document.querySelectorAll('button,[role="button"]')].filter(shown)
    .map(e => clean(e.innerText || (e.getAttribute && e.getAttribute('aria-label')))).filter(t => t && t.length <= 40);
  const inputs = [...document.querySelectorAll('input,textarea,[contenteditable="true"],[role="searchbox"],[role="textbox"]')]
    .filter(e => shown(e) && !/hidden|file|password/i.test(e.type || ''))
    .map(e => 'kolom "' + clean(e.placeholder || (e.getAttribute && e.getAttribute('aria-label'))
      || (e.getAttribute && e.getAttribute('role')) || e.type || 'tanpa label') + '"');
  const headings = [...document.querySelectorAll('[role="dialog"],[aria-modal="true"],[class*="drawer"],[class*="Drawer"],[class*="Modal"]')]
    .filter(shown).map(e => clean(String(e.innerText || '').split('\\n')[0])).filter(Boolean);
  const uniq = list => [...new Set(list)];
  return { buttons: uniq(buttons).slice(0, 24), inputs: uniq(inputs).slice(0, 16), headings: uniq(headings).slice(0, 6) };
})`;
const sanitizeSnapshotPart = value => String(value ?? '').replace(/\s+/g, ' ').trim()
  .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[email]').replace(/\d{9,}/g, '[angka]').slice(0, 80);
export function productSnapshotText(snapshot) {
  const list = (items, max) => (Array.isArray(items) ? items : []).map(sanitizeSnapshotPart).filter(Boolean).slice(0, max).join(', ');
  const parts = [
    list(snapshot?.headings, 4) ? `judul: ${list(snapshot.headings, 4)}` : '',
    list(snapshot?.buttons, 14) ? `tombol: ${list(snapshot.buttons, 14)}` : '',
    list(snapshot?.inputs, 10) ? `kolom: ${list(snapshot.inputs, 10)}` : '',
  ].filter(Boolean);
  return `tampilan terlihat — ${parts.join('; ') || 'tidak ada tombol/kolom terbaca'}`.slice(0, 560);
}
// Did the typed query really land in the focused field? Answered in-page
// as a yes/no + length only; the query itself is never read back out.
export const SEARCH_VALUE = `((want) => {
  const e = document.activeElement;
  if (!e) return { focused: false, ok: false, length: 0 };
  const value = String(e.value ?? e.innerText ?? '');
  return { focused: /INPUT|TEXTAREA/.test(e.tagName || '') || e.isContentEditable === true,
    ok: value.toLowerCase().includes(String(want).toLowerCase().slice(0, 40)), length: value.length };
})`;
const SCROLL_PRODUCT_PANEL = `(() => {
  const panels = [...document.querySelectorAll('[role=dialog],[aria-modal=true],[class*=Modal],[class*=modal],[class*=drawer],[class*=Drawer]')];
  const panel = panels.find(e => /product|produk/i.test(e.innerText || '')) || panels[panels.length - 1];
  if (panel) { panel.scrollTop = panel.scrollHeight; panel.scrollIntoView({ block: 'center' }); }
  return !!panel;
})()`;

// The unsaved-video question blocking the product panel mid-post: answer
// "Continue editing" (stay on THIS job's uploaded video), never Discard.
export async function dismissUnsavedDialog(page, timeoutMs = 900) {
  const clicked = await clickIfVisible(page, SELECTORS.continueEditing, timeoutMs).catch(() => false);
  if (clicked) await pause(page, 700, 1300);
  return clicked;
}
// Is the product search box already on screen? A short, non-throwing probe
// (learned/selector/context layers, ambiguous counts as present) so
// attachProduct only presses entry/Next while the box is NOT there yet:
// pressing Next on a panel that already shows the search closed it again
// (live 2026-12-25, Syafa dress: upload + caption done, cart never added).
export async function probeProductSearch(page, { timeoutMs = 2500 } = {}) {
  const until = Math.min(clock(page) + timeoutMs, page.deadlineAt ?? Infinity);
  for (;;) {
    if (page.learned?.product_search?.length) {
      const learned = await page.find(page.learned.product_search, true).catch(() => null);
      if (learned) return { ...learned, source: "learned" };
    }
    const bySelector = await page.find(SELECTORS.productSearch, true).catch(() => null);
    if (bySelector) return { ...bySelector, source: "selector" };
    const byContext = await page.evaluate(`${PRODUCT_SEARCH_BOX}()`).catch(() => null);
    if (byContext?.ambiguous || byContext?.x) return byContext;
    if (clock(page) >= until) return null;
    await page.sleep(500);
  }
}

// Finds the product search box, layered: known selector wordings, then the
// context-scored finder, polling while the panel renders (slow VPS), then
// Gemini adapt as the last word. Unrecognised after all that: fails with
// the safe snapshot in `detail`, before Post — the video is held, never
// posted without its yellow cart, and the retry reads the same panel
// instead of blindly repeating a wording that no longer exists.
export async function findProductSearch(page, { timeoutMs = 18_000 } = {}) {
  const until = Math.min(clock(page) + timeoutMs, page.deadlineAt ?? Infinity);
  for (let i = 0; ; i++) {
    // A selector learned from an earlier verified attach is tried FIRST;
    // if it no longer matches, the layers below re-learn from the panel
    // as it looks now (and the server rolls the stale one back).
    if (page.learned?.product_search?.length) {
      const learned = await page.find(page.learned.product_search, true).catch(() => null);
      if (learned) return { ...learned, source: "learned" };
    }
    const bySelector = await page.find(SELECTORS.productSearch, true).catch(() => null);
    if (bySelector) return { ...bySelector, source: "selector" };
    const byContext = await page.evaluate(`${PRODUCT_SEARCH_BOX}()`).catch(() => null);
    if (byContext?.ambiguous) {
      const snapshot = await page.evaluate(`${PRODUCT_UI_SNAPSHOT}()`).catch(() => null);
      throw new PostError("ui_changed_product_search", { retry: true, step: "product_search",
        detail: `kolom cari produk ambigu (dua kolom sama meyakinkan: "${byContext.via}" skor ${byContext.score} dan "${byContext.runnerVia}" skor ${byContext.runnerUp}); berhenti aman tanpa klik sembarangan; ${productSnapshotText(snapshot)}` });
    }
    if (byContext?.x) return { ...byContext, source: "context" };
    if (clock(page) >= until) break;
    // An unsaved-video dialog can cover the panel while we poll: answer
    // Continue editing (never Discard this job's video), then keep looking.
    if (i % 4 === 3) { await dismissUnsavedDialog(page, 700).catch(() => false);
      await sweepPopups(page, 1).catch(() => 0);
      await page.evaluate(SCROLL_PRODUCT_PANEL).catch(() => null); }
    await page.sleep(700);
  }
  const adapted = page.adapt ? await page.adapt("product_search").catch(() => null) : null;
  if (adapted?.x) return { ...adapted, source: "adapt",
    spec: adapted.spec ?? page.learnCandidate?.spec ?? null, via: adapted.text ?? page.learnCandidate?.via };
  const snapshot = await page.evaluate(`${PRODUCT_UI_SNAPSHOT}()`).catch(() => null);
  throw new PostError("ui_changed_product_search", { retry: true, step: "product_search",
    detail: productSnapshotText(snapshot) });
}

// Picks the product in the "Add link → Products" dialog: by TikTok Shop product ID, else by name (the whole name, or
// every word of it). A name search's only result that does not match is never picked: a wrong product in the yellow
// cart is worse than a post held for the owner (product_not_found). A search by the product ID itself (`byId`) finds
// exactly that product, so its only result is taken even when the row does not print the ID.
export const PICK_PRODUCT = `((id, name, byId) => {
  const norm = t => String(t || '').replace(/\\s+/g, ' ').trim().toLowerCase();
  const words = norm(name).split(/[^\\p{L}\\p{N}]+/u).filter(w => w.length >= 3);
  const named = text => !!name && (text.includes(norm(name)) || (words.length >= 2 && words.every(w => text.includes(w))));
  const all = (root, sel) => { try { return [...root.querySelectorAll(sel)]; } catch { return []; } };
  const one = (root, sel) => { try { return root.querySelector(sel); } catch { return null; } };
  // The selectable control of a row/card, oldest UI first: radio, then
  // checkbox, then a per-product Add/Pilih button (newer layouts attach
  // straight from the card and may have no Next step at all).
  const controlOf = r => {
    const radio = one(r, 'input[type=radio],[role=radio]');
    if (radio) return { el: radio, kind: 'radio' };
    const box = one(r, 'input[type=checkbox],[role=checkbox]');
    if (box) return { el: box, kind: 'checkbox' };
    const add = all(r, 'button,[role=button]').find(b => /^(add|tambah|tambahkan|pilih|select|gunakan)$/i.test(norm(b.innerText || (b.getAttribute && b.getAttribute('aria-label')))));
    return add ? { el: add, kind: 'add' } : null;
  };
  const seen = new Set(); const rows = [];
  const consider = r => { if (r && !seen.has(r) && controlOf(r)) { seen.add(r); rows.push(r); } };
  for (const r of all(document, 'tr, [role=row], [role=option], [role=listitem], [role=dialog] li, [aria-modal=true] li')) consider(r);
  if (!rows.length) {
    // Card list instead of a table: each card carries its own control; the
    // card is the smallest ancestor that also carries a picture or a price,
    // so the name read is the product's, not the whole dialog's.
    const cards = new Set();
    for (const control of all(document, '[role=dialog] input[type=radio], [role=dialog] [role=radio], [role=dialog] input[type=checkbox], [aria-modal=true] input[type=radio], [aria-modal=true] [role=radio], [aria-modal=true] input[type=checkbox]')) {
      let box = control.parentElement;
      for (let i = 0; i < 6 && box; i++, box = box.parentElement)
        if (one(box, 'img') || /rp|\$/i.test(box.innerText || '')) break;
      if (box) cards.add(box);
    }
    // Cards whose only control is an Add/Pilih button: climb from the
    // button to the card that carries the product name/picture/price.
    for (const btn of all(document, '[role=dialog] button, [role=dialog] [role=button], [aria-modal=true] button, [aria-modal=true] [role=button]')) {
      if (!/^(add|tambah|tambahkan|pilih|select|gunakan)$/i.test(norm(btn.innerText || (btn.getAttribute && btn.getAttribute('aria-label'))))) continue;
      let box = btn.parentElement;
      for (let i = 0; i < 6 && box; i++, box = box.parentElement) {
        const text = norm(box.innerText);
        if ((one(box, 'img') || /rp|\$/.test(text)) && text.length > 3 && text.length < 500) break;
      }
      if (box && box !== btn.parentElement) cards.add(box);
      else if (box) cards.add(box);
    }
    for (const card of cards) consider(card);
  }
  const row = (id && rows.find(r => norm(r.innerText).includes(norm(id)))) || rows.find(r => named(norm(r.innerText))) || (byId && rows.length === 1 ? rows[0] : null);
  if (!row) return { rows: rows.length };
  const control = controlOf(row);
  const shown = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  let target = control ? control.el : row; while (target && !shown(target)) target = target.parentElement;
  target = target || row;
  target.scrollIntoView({ block: 'center' });
  const r = target.getBoundingClientRect();
  return { rows: rows.length, kind: control ? control.kind : 'row', x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
})`;

// The "product name" box of the add-product dialog (shown on the video, with a character limit such as 30): its
// place, the length of what TikTok filled in and the limit. A longer name keeps "Add" from working, so the product
// was never attached (product_not_attached) for products with long names.
export const PRODUCT_TITLE = `(() => {
  const shown = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const inputs = [...document.querySelectorAll('input:not([type]),input[type=text],textarea')]
    .filter(e => shown(e) && e.closest('[role=dialog],[aria-modal=true],[class*=Modal],[class*=modal]') && !/search|cari/i.test(e.placeholder || ''));
  for (const e of inputs) {
    let box = e.parentElement, counter = null;
    for (let i = 0; i < 4 && box && !counter; i++, box = box.parentElement) counter = /(\\d+)\\s*\\/\\s*(\\d+)/.exec(box.innerText || '');
    const limit = e.maxLength > 0 && e.maxLength < 500 ? e.maxLength : Number(counter?.[2] ?? 0);
    if (!limit) continue;
    const r = e.getBoundingClientRect();
    return { length: e.value.length, limit, x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
  }
  return null;
})()`;
// IS THE PRODUCT ON THE POST? Read from the post form itself, not from one class name (TikTok Studio renamed the
// product chip in December 2026 and every tagged post was wrongly held as "produk gagal ditautkan"). The product
// counts as attached when the add-product dialog has closed and the "Add link" area of the form now shows it: the
// product's name (any word of it), its picture, or new content that was not there before.
// Returns { dialog, text, images, named }.
export const ANCHOR_STATE = `((words) => {
  const shown = e => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const norm = t => String(t || '').replace(/\\s+/g, ' ').trim().toLowerCase();
  const dialogs = [...document.querySelectorAll('[role=dialog],[aria-modal=true],[class*=Modal-content],[class*=modal-content]')].filter(shown);
  const dialog = dialogs.some(d => d.querySelector('input[placeholder*="earch" i],input[placeholder*="ari" i],input[placeholder*="product" i],input[placeholder*="produk" i],[role="searchbox"]') || /add product links|tambahkan tautan produk|tambahkan produk|pilih produk|products?|produk/i.test(d.innerText || ''));
  let box = document.querySelector('[data-e2e="anchor_container"]');
  if (!box) {
    const label = [...document.querySelectorAll('div,span,label')].find(e => shown(e) && !e.closest('[role=dialog],[aria-modal=true]') && /^(add link|tambahkan tautan|tambah tautan|link|tautan)$/i.test(norm(e.innerText)));
    box = label ? (label.closest('[class*=anchor],[class*=Anchor],[class*=link-container],[class*=form-item]') || label.parentElement && label.parentElement.parentElement) : null;
  }
  if (!box) return { dialog, text: '', images: 0, named: false };
  const text = norm(box.innerText);
  const images = [...box.querySelectorAll('img')].filter(shown).length;
  const named = words.some(w => w.length >= 3 && text.includes(w.toLowerCase()));
  return { dialog, text: text.slice(0, 300), images, named };
})`;
export function productWords(name) {
  return [...new Set(String(name ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(word => word.length >= 3 && !/^(dan|the|and|untuk|wanita|pria|anak|baju)$/.test(word)))].slice(0, 12);
}
export function anchorAttached(before, after) {
  if (!after || after.dialog) return false;
  if (after.named || after.images > (before?.images ?? 0)) return true;
  // New content in the link area that is more than its empty "Add" button (e.g. "1 product" or the product title).
  return !!after.text && after.text !== (before?.text ?? '') && after.text.replace(/\b(add|tambahkan|tambah|link|tautan)\b/g, '').trim().length >= 6;
}

// A product name cut to `limit` characters at a word boundary ("AG - Jisoo Blazer [Tanpa Inner] Wanita ..." -> "AG - Jisoo Blazer").
export function shortProductName(name, limit) {
  const clean = String(name ?? "").replace(/\s+/g, " ").trim();
  if (clean.length <= limit) return clean;
  let cut = "";
  for (const word of clean.split(" ")) { const next = cut ? cut + " " + word : word; if (next.length > limit) break; cut = next; }
  // A bracket left open by the cut ("Blazer [Tanpa") is dropped with what follows it.
  if (/[[(][^\])]*$/.test(cut)) cut = cut.replace(/\s*[[(][^\])]*$/, "");
  return (cut || clean.slice(0, limit)).replace(/[\s,.;:\-–|(\[]+$/, "");
}


// The Next button of the open "Add product links" dialog, whatever tag TikTok
// renders it as, plus whether a product radio is ticked. Screenshot
// 2026-12-19: product ticked, Next enabled, upload stuck there — the
// button-only selectors missed it. `click:true` presses it in the DOM as a
// last resort when a coordinate click does not move the dialog on.
export const PRODUCT_NEXT = `((click) => {
  const shown = e => { if (!e || !e.isConnected) return false; const r = e.getBoundingClientRect(); const st = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) !== 0; };
  const norm = t => String(t || '').replace(/\\s+/g, ' ').trim();
  const dialogs = [...document.querySelectorAll('[role=dialog],[aria-modal=true],[class*=Modal],[class*=modal]')].filter(shown);
  const dialog = dialogs.find(d => /add product links|tambahkan tautan produk|showcase products|produk etalase/i.test(d.innerText || '')
    || d.querySelector('input[placeholder*="earch" i],input[placeholder*="ari" i]')) || dialogs[dialogs.length - 1];
  if (!dialog) return null;
  const checked = [...dialog.querySelectorAll('input[type=radio],[role=radio],input[type=checkbox],[role=checkbox]')]
    .filter(e => e.checked || e.getAttribute('aria-checked') === 'true' || e.getAttribute('data-state') === 'checked').length;
  const btn = [...dialog.querySelectorAll('button,[role=button],div,span')]
    .filter(e => shown(e) && /^(next|berikutnya|selanjutnya)$/i.test(norm(e.innerText)))
    .sort((a, b) => norm(a.innerText).length - norm(b.innerText).length)[0];
  if (!btn) return { checked, missing: true };
  const target = btn.closest('button,[role=button]') || btn;
  const disabled = target.disabled === true || target.getAttribute('aria-disabled') === 'true'
    || target.getAttribute('data-disabled') === 'true' || /disabled/i.test(String(target.className));
  target.scrollIntoView({ block: 'center', inline: 'center' });
  const r = target.getBoundingClientRect();
  if (click && !disabled) target.click();
  return { checked, disabled, x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
})`;

export async function attachProduct(page, product) {
  // An unsaved-video dialog may already cover the form: stay on this
  // job's video (Continue editing), never Discard it.
  await dismissUnsavedDialog(page, 700);
  // "Add link" only exists for accounts that may tag products (TikTok Shop affiliate / seller).
  let add = await waitFor(page, SELECTORS.addLink, { timeoutMs: 12_000, step: "add_link" })
    .catch(() => { throw new PostError("product_link_unavailable", { step: "add_link" }); });
  const words = productWords(product.name);
  const before = await page.evaluate(`${ANCHOR_STATE}(${JSON.stringify(words)})`).catch(() => null);
  // Open the product panel, variant by variant, but ONLY press the next
  // control while the search box is not on screen yet (live 2026-12-25:
  // entry opened the search directly and the unconditional Next after it
  // closed/advanced the wrong panel, so the yellow cart never attached).
  // If a press closed the panel instead, reopen it and try the shorter
  // path; bounded, then findProductSearch fails with the safe snapshot.
  let searchReady = null;
  for (let attempt = 0; attempt < 3 && !searchReady; attempt++) {
    if (attempt > 0) {
      await dismissUnsavedDialog(page, 700);
      add = await waitFor(page, SELECTORS.addLink, { timeoutMs: 5000, step: "add_link" }).catch(() => null);
      if (!add) break;
    }
    await clickFound(page, add);
    await pause(page, 1200, 2500);
    await dismissUnsavedDialog(page, 900);
    searchReady = await probeProductSearch(page);
    if (searchReady) break;
    // Choose the product source ("Products"/"Produk etalase") when shown.
    if (await clickIfVisible(page, SELECTORS.productEntry, 2500)) {
      await pause(page, 800, 1600);
      await dismissUnsavedDialog(page, 900);
      searchReady = await probeProductSearch(page);
      if (searchReady) break;
    }
    // The old type-choice Next: only while the search box is still absent.
    if (await clickIfVisible(page, SELECTORS.next, 2500)) {
      await pause(page, 800, 1800);
      await dismissUnsavedDialog(page, 900);
      searchReady = await probeProductSearch(page);
    }
  }
  const queries = [product.id, product.name].filter(Boolean);
  let picked = null;
  // Self-healing proof chain: a box found by scanning/adapt only becomes
  // a learned selector after filled -> results -> attached all verify.
  const proof = { filled: false, results: false, attached: false };
  let learnCandidate = null;
  const learnedResult = () => learnCandidate?.spec && proof.filled && proof.results && proof.attached
    ? { learned: { step: "product_search", spec: learnCandidate.spec, via: learnCandidate.via ?? null,
        score: learnCandidate.score ?? null, source: learnCandidate.source, proof: { ...proof } } }
    : {};
  for (const query of queries) {
    const box = await findProductSearch(page);
    if ((box.source === "context" || box.source === "adapt") && box.spec)
      learnCandidate = { spec: box.spec, via: box.via ?? box.text ?? null, score: box.score ?? null, source: box.source };
    await clickFound(page, box);
    await pause(page, 300, 700);
    await page.selectAll(); await page.press("Backspace");
    for (const ch of String(query).slice(0, 80)) { await page.typeChar(ch); await page.sleep(humanDelay(30, 90, page.rand)); }
    // The query must really be in the box before searching: a re-render
    // can steal focus mid-typing (the caption 36/361 lesson), and searching
    // an empty/wrong box reads as "product not found" forever.
    let landed = await page.evaluate(`${SEARCH_VALUE}(${JSON.stringify(String(query).slice(0, 80))})`).catch(() => null);
    if (landed && !landed.ok) {
      const again = await findProductSearch(page, { timeoutMs: 6000 }).catch(() => box);
      await clickFound(page, again);
      await page.selectAll(); await page.press("Backspace");
      if (page.insertText) await page.insertText(String(query).slice(0, 80));
      else for (const ch of String(query).slice(0, 80)) await page.typeChar(ch);
      await pause(page, 400, 800);
      landed = await page.evaluate(`${SEARCH_VALUE}(${JSON.stringify(String(query).slice(0, 80))})`).catch(() => null);
      if (landed && !landed.ok) {
        const snapshot = await page.evaluate(`${PRODUCT_UI_SNAPSHOT}()`).catch(() => null);
        throw new PostError("ui_changed_product_search", { retry: true, step: "product_search",
          detail: `ketikan pencarian produk tidak masuk ke kolomnya; ${productSnapshotText(snapshot)}` });
      }
    }
    if (landed?.ok) proof.filled = true;
    // Search via the panel's own button when it has one, else Enter.
    if (!await clickIfVisible(page, SELECTORS.productSearchButton, 1200)) await page.press("Enter");
    // Poll for the result row instead of one fixed wait: on a slow VPS the
    // list can take well over 3 s, and a single early read used to report
    // product_not_found for a product that was about to appear. The panel
    // is scrolled between polls so a below-the-fold row is reached.
    for (let i = 0; i < 16 && !picked; i++) {
      await page.sleep(i ? 900 : 2200);
      const hit = await page.evaluate(`${PICK_PRODUCT}(${JSON.stringify(product.id ?? "")}, ${JSON.stringify(query === product.id ? "" : String(product.name ?? ""))}, ${query === product.id})`).catch(() => null);
      if (hit?.x) { proof.results = true; await clickFound(page, hit); picked = hit; break; }
      if (i % 4 === 3) await page.evaluate(SCROLL_PRODUCT_PANEL).catch(() => null);
    }
    if (picked) break;
  }
  if (!picked) throw new PostError("product_not_found", { step: "product_pick" });
  await pause(page, 800, 1800);
  // A per-product Add/Pilih button may attach straight away (no Next, no
  // title step): only continue to Next/Add when the panel is still open
  // and the product is not on the form yet. Verification is the same
  // anchor read as the end of this function — never assumed.
  if (picked.kind === "add") {
    for (let i = 0; i < 8; i++) {
      const after = await page.evaluate(`${ANCHOR_STATE}(${JSON.stringify(words)})`).catch(() => null);
      if (anchorAttached(before, after)) { proof.attached = true; return learnedResult(); }
      if (await page.evaluate(PRODUCT_TITLE).catch(() => null) || await page.find(SELECTORS.add).catch(() => null)) break;
      if (!after?.dialog && i >= 2) break;
      await page.sleep(800);
    }
    const after = await page.evaluate(`${ANCHOR_STATE}(${JSON.stringify(words)})`).catch(() => null);
    if (anchorAttached(before, after)) { proof.attached = true; return learnedResult(); }
    if (!after?.dialog && !(await page.evaluate(PRODUCT_TITLE).catch(() => null))
      && !(await page.find(SELECTORS.add).catch(() => null)))
      throw new PostError("product_not_attached", { step: "product_verify" });
  }
  // Next of the product list, once it can be pressed (it stays grey until the product's circle is ticked); then the
  // "Product name" step must appear. Pressed again (and the circle ticked again) if the list is still there.
  for (let i = 0; ; i++) {
    if (picked.kind === "add" && (await page.evaluate(PRODUCT_TITLE).catch(() => null)
      || await page.find(SELECTORS.add).catch(() => null))) break;
    let next = await page.evaluate(`${PRODUCT_NEXT}(false)`).catch(() => null);
    if (!next?.x) next = await waitFor(page, SELECTORS.next, { timeoutMs: 10_000, step: "product_next", retry: false });
    for (let k = 0; k < 6 && next.disabled; k++) { await page.sleep(800);
      next = await page.evaluate(`${PRODUCT_NEXT}(false)`).catch(() => null) ?? next; }
    // No radio ticked: the pick click missed, tick it again before Next.
    if (next.checked === 0 && i < 2) { await clickFound(page, picked); await pause(page, 600, 1200); continue; }
    if (next.disabled) { if (i >= 2) throw new PostError("ui_changed_product_next", { step: "product_next", retry: false }); await clickFound(page, picked); await pause(page, 600, 1200); continue; }
    await clickFound(page, next);
    await pause(page, 1200, 2000);
    if (await page.evaluate(PRODUCT_TITLE).catch(() => null) || await page.find(SELECTORS.add).catch(() => null)) break;
    // Still on the product list: the coordinate click did not land (overlay
    // or footer scroll). Press Next in the DOM once, then verify again.
    if (i === 1) { await page.evaluate(`${PRODUCT_NEXT}(true)`).catch(() => null); await pause(page, 1200, 2000);
      if (await page.evaluate(PRODUCT_TITLE).catch(() => null) || await page.find(SELECTORS.add).catch(() => null)) break; }
    if (i >= 2) throw new PostError("ui_changed_product_next", { step: "product_next", retry: false });
  }
  // TikTok fills the name shown on the video with the product's full title; one over its limit is shortened first.
  const title = await page.evaluate(PRODUCT_TITLE).catch(() => null);
  if (title?.x && title.length > title.limit) {
    await clickFound(page, title);
    await page.selectAll(); await page.press("Backspace");
    for (const ch of shortProductName(product.name || "Produk", title.limit)) { await page.typeChar(ch); await page.sleep(humanDelay(30, 90, page.rand)); }
    await pause(page, 600, 1200);
  }
  await click(page, SELECTORS.add, { timeoutMs: 10_000, step: "product_add", retry: false });
  for (let i = 0; i < 20; i++) {
    await page.sleep(1000);
    if (await page.find(SELECTORS.productChip).catch(() => null)) return;
    const after = await page.evaluate(`${ANCHOR_STATE}(${JSON.stringify(words)})`).catch(() => null);
    if (anchorAttached(before, after)) { proof.attached = true; return learnedResult(); }
    // The dialog is still open on a last confirming step ("Add"/"Done"/"Selesai"): pressed once more.
    if (after?.dialog && i === 4) await clickIfVisible(page, ["Add", "Tambahkan", "Done", "Selesai", "Confirm", "Konfirmasi"].map(label =>
      ({ xpath: `//*[@role='dialog' or @aria-modal='true']//button[normalize-space(.)='${label}' and not(@disabled)]` })), 2000);
  }
  throw new PostError("product_not_attached", { step: "product_verify" });
}

// ---------- scheduling in TikTok Studio ----------

// The date and time of `at` (ms) as the browser shows them (TikTok Studio schedules in the browser's own time zone).
export const LOCAL_PARTS = at => `(() => { const d = new Date(${Number(at)}); return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate(), h: d.getHours(), min: d.getMinutes() }; })()`;
// The open calendar: { move: 1|-1, x, y } (the arrow to the wanted month), { x, y } (the wanted day), or { error }.
export const CALENDAR = `((y, m, d) => {
  const shown = e => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const at = e => { e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
  const names = [['jan'], ['feb'], ['mar'], ['apr'], ['may', 'mei'], ['jun'], ['jul'], ['aug', 'agu', 'ags'], ['sep'], ['oct', 'okt'], ['nov'], ['dec', 'des']];
  const title = [...document.querySelectorAll('[class*="month-title"],[class*="month-header"],[class*="calendar"] [class*="title"],[class*="calendar"] [class*="header"]')]
    .find(e => shown(e) && /\\d{4}/.test(e.innerText || ''));
  if (!title) return { error: 'no_calendar' };
  const text = (title.innerText || '').toLowerCase();
  const year = Number(text.match(/\\d{4}/)[0]);
  const numeric = text.match(/(\\d{4})[-\\/.](\\d{1,2})/);
  const month = numeric ? Number(numeric[2]) : names.findIndex(list => list.some(n => text.includes(n))) + 1;
  if (!month) return { error: 'unreadable_month', text };
  const diff = (y - year) * 12 + (m - month);
  if (diff) {
    const arrows = [...document.querySelectorAll('[class*="arrow"],[aria-label*="prev" i],[aria-label*="next" i],[aria-label*="sebelum" i],[aria-label*="berikut" i],[class*="calendar"] button,[class*="calendar"] svg')].filter(shown);
    if (arrows.length < 2) return { error: 'no_arrows' };
    return { move: diff > 0 ? 1 : -1, ...at(diff > 0 ? arrows[arrows.length - 1] : arrows[0]) };
  }
  const box = title.closest('[class*="calendar"]') || document;
  const cells = [...box.querySelectorAll('[class*="day"],[class*="Day"],td,button,[role="gridcell"]')].filter(e => shown(e) && Number((e.innerText || '').trim()) === d
    && !/disabled|invalid|other|prev|next|outside/i.test(e.className + ' ' + (e.parentElement ? e.parentElement.className : ''))
    && e.getAttribute('aria-disabled') !== 'true');
  if (!cells.length) return { error: 'day_not_selectable' };
  return at(cells[0]);
})`;
// What the date and time fields show now.
export const READ_SCHEDULE = `(() => {
  const text = e => e ? String(e.value || e.innerText || e.textContent || '').trim() : '';
  const visible = e => { if (!e) return false; const r = e.getBoundingClientRect(); const st = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none'; };
  const pick = list => { for (const x of list) { const nodes = document.evaluate(x, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
    for (let i = 0; i < nodes.snapshotLength; i++) { const r = nodes.snapshotItem(i); if (visible(r)) return r; } } return null; };
  const date = pick(["//div[contains(@class,'date-picker-input')]", "//input[contains(@class,'date-picker')]", "//*[@data-e2e='schedule_date_picker']",
    "//*[contains(@data-e2e,'schedule') and contains(@data-e2e,'date')]", "//*[contains(@class,'DatePicker')]//input",
    "//input[contains(@placeholder,'YYYY') or contains(@placeholder,'MM/DD') or contains(@placeholder,'DD/MM') or contains(@placeholder,'date') or contains(@placeholder,'tanggal')]"]);
  const time = pick(["//div[contains(@class,'time-picker-input')]", "//input[contains(@class,'time-picker')]", "//*[@data-e2e='schedule_time_picker']",
    "//*[contains(@data-e2e,'schedule') and contains(@data-e2e,'time')]", "//*[contains(@class,'TimePicker')]//input",
    "//input[contains(@placeholder,'HH:MM') or contains(@placeholder,'hh:mm') or contains(@placeholder,'time') or contains(@placeholder,'waktu')]"]);
  const inner = e => e && e.querySelector ? (e.querySelector('input') ? e.querySelector('input').value : '') : '';
  let dateText = text(date) || inner(date), timeText = text(time) || inner(time);
  if (!dateText || !timeText) {
    const pool = [...document.querySelectorAll('input,div[role=button],div[tabindex],span,div')].filter(visible);
    for (const e of pool) { const t = text(e); if (t.length > 40) continue;
      if (!dateText && /\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{1,2}\s+(jan|feb|mar|apr|may|mei|jun|jul|aug|agu|ags|sep|oct|okt|nov|dec|des)[a-z]*|\b(jan|feb|mar|apr|may|mei|jun|jul|aug|agu|ags|sep|oct|okt|nov|dec|des)[a-z]*\s+\d{1,2}\b/i.test(t)) dateText = t;
      if (!timeText && /^\d{1,2}[:.]\d{2}\s*(am|pm)?$/i.test(t)) timeText = t; }
  }
  return { date: dateText, time: timeText };
})()`;
const MONTHS = [['jan'], ['feb'], ['mar'], ['apr'], ['may', 'mei'], ['jun'], ['jul'], ['aug', 'agu', 'ags'], ['sep'], ['oct', 'okt'], ['nov'], ['dec', 'des']];
// Does the date field show day d of month m in year y? ("2026-12-07", "07/12/2026", "Dec 7, 2026", "7 Des 2026")
export function dateShows(text, { y, m, d }) {
  const value = String(text ?? '').toLowerCase();
  const numbers = (value.match(/\d+/g) ?? []).map(Number);
  if (!numbers.includes(d)) return false;
  // "19 Des" without a year is unambiguous inside TikTok's 10-day window.
  if (!numbers.includes(y)) return MONTHS[m - 1].some(name => value.includes(name)) ||
    numbers.length === 2 && numbers.includes(m);
  if (MONTHS[m - 1].some(name => value.includes(name))) return true;
  const rest = numbers.filter(n => n !== y);
  return rest.length === 2 && rest.includes(m) && rest.includes(d) || rest.length === 1 && m === d && rest[0] === d;
}
// Does the time field show h:min? ("19:05", "7:05 PM")
export function timeShows(text, { h, min }) {
  const match = String(text ?? '').match(/(\d{1,2})\s*[:.]\s*(\d{2})\s*(am|pm)?/i);
  if (!match) return false;
  let hour = Number(match[1]);
  if (match[3]) hour = hour % 12 + (/pm/i.test(match[3]) ? 12 : 0);
  return hour === h && Number(match[2]) === min;
}


// A schedule date/time field by what it shows, for Studio layouts where the
// picker classes changed (schedule_date failures, 2026-12-19): a visible
// input/div near the Schedule choice whose value/placeholder/aria-label
// looks like a date (kind 'date') or a time (kind 'time').
export const SCHEDULE_FIELD = `((kind) => {
  const shown = e => { if (!e || !e.isConnected) return false; const r = e.getBoundingClientRect(); const st = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) !== 0; };
  const text = e => String(e.value || e.getAttribute('placeholder') || e.getAttribute('aria-label') || e.getAttribute('name') || e.id || e.getAttribute('data-e2e') || e.innerText || '').trim();
  const dateLike = t => /\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{1,2}\s+(jan|feb|mar|apr|may|mei|jun|jul|aug|agu|ags|sep|oct|okt|nov|dec|des)[a-z]*|\b(jan|feb|mar|apr|may|mei|jun|jul|aug|agu|ags|sep|oct|okt|nov|dec|des)[a-z]*\s+\d{1,2}\b|yyyy|mm\/dd|dd\/mm|tanggal|\bdate\b|^\d{1,2}[-/.]\d{1,2}$|select|pilih/i.test(t);
  const timeLike = t => /\d{1,2}[:.]\d{2}|hh:mm|\bwaktu\b|\btime\b|jam/i.test(t);
  const want = kind === 'date' ? dateLike : timeLike;
  const pool = [...document.querySelectorAll('input,[role=combobox],[role=textbox],div[role=button],div[tabindex],button,div,span,[aria-haspopup]')]
    .filter(e => shown(e) && !e.closest('[role=dialog],[aria-modal=true]') && (want(text(e)) || /calendar|clock|date|time/i.test(String(e.className || '') + ' ' + (e.getAttribute('aria-haspopup') || ''))) && text(e).length <= 40
      && (e.matches('input,[role=combobox],[role=textbox],div[role=button],div[tabindex],button')
        || /picker|input|select|field/i.test(String(e.className || '')) || getComputedStyle(e).cursor === 'pointer'));
  // Prefer fields in a schedule/when-to-post section, then the smallest.
  pool.sort((a, b) => {
    const sec = e => { let n = e; for (let i = 0; i < 6 && n; i++, n = n.parentElement)
      if (/when to post|kapan posting|schedule|jadwal/i.test(n.innerText || '')) return 0; return 1; };
    return sec(a) - sec(b) || text(a).length - text(b).length;
  });
  const e = pool[0]; if (!e) return null;
  e.scrollIntoView({ block: 'center', inline: 'center' });
  const r = e.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, text: text(e).slice(0, 40) };
})`;

// The date/time fields by their place in the "When to post" section, for
// Studio layouts where neither the picker classes nor a recognisable
// value/placeholder survive (schedule_date retrying for hours on Mukena
// and Jas Hujan, 2026-12-19): the smallest section that says "When to
// post" and offers Schedule, then its field-like elements in DOM order
// (the radios and the Post/Schedule button excluded). A field whose
// text already looks like a date/time wins that slot; the rest fill in
// by position (date first, time second, as Studio lays them out).
export const SCHEDULE_FIELDS = `(() => {
  const shown = e => { if (!e || !e.isConnected) return false; const r = e.getBoundingClientRect(); const st = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) !== 0; };
  const text = e => String(e.value || e.getAttribute('placeholder') || e.getAttribute('aria-label') || e.getAttribute('name') || e.id || e.getAttribute('data-e2e') || e.innerText || '').trim();
  const dateLike = t => /\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{1,2}\s+(jan|feb|mar|apr|may|mei|jun|jul|aug|agu|ags|sep|oct|okt|nov|dec|des)[a-z]*|\b(jan|feb|mar|apr|may|mei|jun|jul|aug|agu|ags|sep|oct|okt|nov|dec|des)[a-z]*\s+\d{1,2}\b|yyyy|mm\/dd|dd\/mm|tanggal|\bdate\b|^\d{1,2}[-/.]\d{1,2}$|select|pilih/i.test(t);
  const timeLike = t => /^\d{1,2}[:.]\d{2}\s*(am|pm)?$/i.test(t) || /hh:mm|\bwaktu\b|\btime\b/i.test(t);
  const sections = [...document.querySelectorAll('div,section,fieldset')]
    .filter(e => shown(e) && (/when to post|kapan (mem)?posting|waktu posting|jadwal posting|posting time/i.test(e.innerText || '')
      || (/schedule|jadwal/i.test(e.innerText || '') && (e.innerText || '').length <= 600))
      && /schedule|jadwal/i.test(e.innerText || ''))
    .sort((a, b) => (a.innerText || '').length - (b.innerText || '').length);
  for (const section of sections) {
    let fields = [...section.querySelectorAll('input,[role=combobox],[role=textbox],div[role=button],div[tabindex],button,div,span,[aria-haspopup]')]
      .filter(e => shown(e) && !e.closest('[role=dialog],[aria-modal=true]')
        && !(e.matches('input') && /radio|checkbox|file|hidden/.test(e.type || ''))
        && !e.querySelector('input[type=radio],input[type=checkbox]')
        && text(e).length <= 40
        && (e.matches('input,[role=combobox],[role=textbox],div[role=button],div[tabindex],button')
          || /picker|input|select|field|date|time|calendar|clock/i.test(String(e.className || '')) || e.hasAttribute('aria-haspopup') || dateLike(text(e)) || timeLike(text(e))
          || getComputedStyle(e).cursor === 'pointer')
        && !/^(schedule|jadwalkan|jadwal|now|sekarang|post|posting|publish)$/i.test(text(e)));
    // Drop ancestors of another field (the wrapper around the input).
    fields = fields.filter(e => !fields.some(other => other !== e && e.contains(other)));
    if (!fields.length) continue;
    const at = e => { e.scrollIntoView({ block: 'center', inline: 'center' }); const r = e.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, text: text(e).slice(0, 40) }; };
    const date = fields.find(e => dateLike(text(e))) || fields.find(e => !timeLike(text(e))) || null;
    const time = fields.find(e => e !== date && timeLike(text(e))) || fields.find(e => e !== date) || null;
    if (date || time) return { date: date ? at(date) : null, time: time ? at(time) : null };
  }
  return null;
})()`;

// Sets "When to post" to Schedule at `at` (ms, a multiple of 5 minutes). Every step happens before anything is
// published; whatever goes wrong here throws schedule_unavailable, and the video is posted at its time instead.
export async function setSchedule(page, at) {
  const unavailable = step => new PostError("schedule_unavailable", { step });
  try {
    const want = await page.evaluate(LOCAL_PARTS(at));
    if (!want || want.min % 5) throw unavailable("schedule_time");
    const option = await page.find(SELECTORS.scheduleOption, true).catch(() => null) ?? await (async () => {
      for (let i = 0; i < 8; i++) { await page.sleep(1000); const found = await page.find(SELECTORS.scheduleOption, true).catch(() => null); if (found) return found; }
      return null;
    })();
    const chosen = option ?? (page.learned?.schedule_option ? await page.find(page.learned.schedule_option, true).catch(() => null) : null)
      ?? (page.adapt ? await page.adapt("schedule_option").catch(() => null) : null);
    if (!chosen || chosen.disabled) throw unavailable("schedule_option");
    // Never the main Schedule/Post button: a bare button (no radio/switch/
    // tab/label choice semantics) labelled Schedule would publish at once.
    if (chosen.kind === 'button' && /^(schedule|jadwalkan|post|posting|publish)$/i.test(String(chosen.text || '').trim()))
      throw unavailable("schedule_option");
    // Already chosen (a retry, or TikTok remembered it): clicking again would switch Schedule OFF and the
    // date/time fields would vanish, which is how a hand-over used to fail schedule_date.
    if (!chosen.checked) await clickFound(page, chosen);
    await pause(page, 900, 1600);
    // "Allow your video to be saved for scheduled posting?": Allow (TikTok keeps the video until its time).
    if (await clickIfVisible(page, SELECTORS.scheduleAllow, 4000)) await pause(page, 900, 1600);
    await clickIfVisible(page, SELECTORS.gotIt, 2000);
    // The date/time fields, however Studio lays them out today: picker
    // classes first, then a value-shaped field, then the fields by their
    // place in the "When to post" section, then a way learned earlier,
    // then Gemini adapt (screenshot, verified element) as the last word.
    const findField = async kind => {
      const specs = kind === 'date' ? SELECTORS.datePicker : SELECTORS.timePicker;
      return await page.find(specs, true).catch(() => null)
        ?? (page.learned?.[`schedule_${kind}`] ? await page.find(page.learned[`schedule_${kind}`], true).catch(() => null) : null)
        ?? await page.evaluate(`${SCHEDULE_FIELD}('${kind}')`).catch(() => null)
        ?? (await page.evaluate(SCHEDULE_FIELDS).catch(() => null))?.[kind];
    };
    // The date: open the calendar, go to the month, pick the day. On a slow
    // VPS the fields can take well over 8s to appear, the first click
    // sometimes only scrolls the section into view, and the Allow dialog
    // can arrive late and cover the fields: keep clearing dialogs and
    // re-click Schedule while it still reads unchosen, before giving up.
    let date = await findField('date');
    for (let i = 0; i < 15 && !date; i++) {
      await sweepPopups(page, 1).catch(() => {});
      await page.sleep(1000);
      // The fields may only render once their section is on screen (lazy form sections on a slow VPS).
      await page.evaluate(`(() => { const el = [...document.querySelectorAll('div,span,label')].find(e => /^(when to post|kapan (mem)?posting|waktu posting|jadwal posting)$/i.test((e.innerText || '').trim()));
        if (el) el.scrollIntoView({ block: 'center' }); return !!el; })()`).catch(() => null);
      if (await clickIfVisible(page, SELECTORS.scheduleAllow, 600)) await pause(page, 700, 1200);
      date = await findField('date');
      if (!date && (i === 4 || i === 9)) {
        // Checked on paper but the date section stayed collapsed (remembered
        // draft / re-render): toggle Now -> Schedule so Studio renders it.
        const nowOption = await page.find([{ xpath: "//label[.//input[@type='radio'] and (normalize-space(.)='Now' or normalize-space(.)='Sekarang' or starts-with(normalize-space(.),'Now ') or starts-with(normalize-space(.),'Sekarang '))]" },
          { xpath: "//*[@role='radio' and (normalize-space(.)='Now' or normalize-space(.)='Sekarang')]" }], true).catch(() => null);
        if (nowOption && !nowOption.disabled && !nowOption.checked) { await clickFound(page, nowOption); await pause(page, 700, 1200); }
        const again = await page.find(SELECTORS.scheduleOption, true).catch(() => null);
        // A radio never toggles off, so re-clicking a Schedule radio that only LOOKED checked (its container
        // read as checked while Now was chosen) is safe and is what makes the fields appear.
        if (again && !again.disabled && (!again.checked || again.kind === 'radio')) { await clickFound(page, again); await pause(page, 900, 1600);
          if (await clickIfVisible(page, SELECTORS.scheduleAllow, 3000)) await pause(page, 900, 1600); }
      }
    }
    if (!date && page.adapt) date = await page.adapt("schedule_date").catch(() => null);
    if (!date) throw unavailable("schedule_date");
    await clickFound(page, date);
    await pause(page, 700, 1200);
    let picked = false;
    for (let i = 0, reopened = 0; i < 20 && !picked; i++) {
      const cell = await page.evaluate(`${CALENDAR}(${want.y}, ${want.m}, ${want.d})`).catch(() => null);
      if (!cell || cell.error) {
        // The click may have only focused/scrolled the field, or a dialog
        // covered it: clear dialogs and click the field again (twice)
        // instead of failing the whole hand-over at once.
        if (reopened >= 2) throw unavailable("schedule_calendar");
        reopened++;
        if (await clickIfVisible(page, SELECTORS.scheduleAllow, 800)) await pause(page, 700, 1200);
        const again = await findField('date');
        if (!again) throw unavailable("schedule_date");
        await clickFound(page, again);
        await pause(page, 700, 1200);
        continue;
      }
      await page.clickAt(cell.x, cell.y);
      await pause(page, 500, 900);
      picked = !cell.move;
    }
    if (!picked) throw unavailable("schedule_calendar");
    // The time: open the list, pick the hour, then the minute.
    let time = await findField('time');
    for (let i = 0; i < 15 && !time; i++) { await sweepPopups(page, 1).catch(() => {}); await page.sleep(1000); time = await findField('time'); }
    if (!time && page.adapt) time = await page.adapt("schedule_time").catch(() => null);
    if (!time) throw unavailable("schedule_time");
    await clickFound(page, time);
    await pause(page, 700, 1200);
    const findHour = h => page.find([{ xpath: `//span[contains(@class,'timepicker-left') and number(normalize-space(.))=${h}]` },
      { xpath: `//*[contains(@class,'hour')]//*[not(*) and number(normalize-space(.))=${h}]` },
      { xpath: `//*[@role='option' or @role='listbox']//*[not(*) and (normalize-space(.)='${h}' or normalize-space(.)='${String(h).padStart(2, '0')}')]` },
      { xpath: `//li[not(*) and (normalize-space(.)='${h}' or normalize-space(.)='${String(h).padStart(2, '0')}')]` },
      { xpath: `//*[contains(@class,'time-picker') or contains(@class,'timepicker') or contains(@class,'TimePicker')]//*[not(*) and (normalize-space(.)='${h}' or normalize-space(.)='${String(h).padStart(2, '0')}')]` }], true).catch(() => null);
    let hour = await findHour(want.h);
    if (!hour) {
      // The list may not have opened (the click only focused the field):
      // click the time field once more and look again before failing.
      const again = await findField('time');
      if (again) { await clickFound(page, again); await pause(page, 700, 1200); hour = await findHour(want.h); }
    }
    if (!hour && (want.h > 12 || want.h === 0)) {
      // 12-hour Studio: 20.00 is "8" + PM, 00.00 is "12" + AM. The picker
      // was assumed 24-hour, so evening slots could never be found.
      hour = await findHour(want.h % 12 || 12);
      if (hour) {
        await clickFound(page, hour); await pause(page, 500, 900);
        await clickIfVisible(page, [{ xpath: `//*[not(*) and normalize-space(.)='${want.h >= 12 ? 'PM' : 'AM'}']` }], 3000);
        hour = null; // clicked above, meridiem included
      }
    }
    if (hour) await clickFound(page, hour);
    else {
      // Either the 12-hour path already clicked, or nothing was found:
      // only the field read-back can tell, and the final check re-verifies.
      const shownNow = await page.evaluate(READ_SCHEDULE).catch(() => null);
      if (!shownNow || !timeShows(shownNow.time, want)) throw unavailable("schedule_hour");
    }
    await pause(page, 500, 900);
    const findMinute = () => page.find([{ xpath: `//span[contains(@class,'timepicker-right') and number(normalize-space(.))=${want.min}]` },
      { xpath: `//*[contains(@class,'minute')]//*[not(*) and number(normalize-space(.))=${want.min}]` },
      { xpath: `//*[@role='option' or @role='listbox']//*[not(*) and (normalize-space(.)='${want.min}' or normalize-space(.)='${String(want.min).padStart(2, '0')}')]` },
      { xpath: `//li[not(*) and (normalize-space(.)='${want.min}' or normalize-space(.)='${String(want.min).padStart(2, '0')}')]` },
      { xpath: `//*[contains(@class,'time-picker') or contains(@class,'timepicker') or contains(@class,'TimePicker')]//*[not(*) and (normalize-space(.)='${want.min}' or normalize-space(.)='${String(want.min).padStart(2, '0')}')]` }], true).catch(() => null);
    let minute = await findMinute();
    if (!minute) {
      // Picking the hour closed the list on some layouts: reopen it once.
      const again = await findField('time');
      if (again) { await clickFound(page, again); await pause(page, 700, 1200); minute = await findMinute(); }
    }
    if (!minute) throw unavailable("schedule_minute");
    await clickFound(page, minute);
    await pause(page, 500, 900);
    await page.press("Escape").catch(() => {});
    await pause(page, 500, 900);
    // Read back what the fields show: anything but exactly the wanted date and time is not scheduled.
    // The section fields are the fallback reader when the class-based one
    // sees nothing (same layout change that hid the fields themselves).
    let shown = await page.evaluate(READ_SCHEDULE).catch(() => null);
    if (!shown || !dateShows(shown.date, want) || !timeShows(shown.time, want)) {
      const fields = await page.evaluate(SCHEDULE_FIELDS).catch(() => null);
      if (fields) shown = { date: fields.date?.text ?? shown?.date ?? '', time: fields.time?.text ?? shown?.time ?? '' };
    }
    if (!shown || !dateShows(shown.date, want) || !timeShows(shown.time, want))
      throw new PostError("schedule_unavailable", { step: "schedule_check",
        detail: `jadwal terbaca ${shown?.date || '-'} ${shown?.time || '-'}, diminta ${want.y}-${want.m}-${want.d} ${want.h}:${String(want.min).padStart(2, '0')}` });
    return want;
  } catch (error) {
    if (error instanceof PostError) throw error;
    throw unavailable("schedule");
  }
}

// The whole post. Returns { url? } once TikTok confirms it; throws PostError otherwise.
// With `scheduleAt` (ms) it is scheduled in TikTok Studio for that time instead, and returns { scheduled: true }.
// "AI-generated content" (Settings → Show more) is ALWAYS turned on: every Asiko video is made with AI, and TikTok
// may take down realistic AI videos without the label. Without the label a video is never posted.
// Finds the switch that belongs to a Settings label ("AI-generated content", "Automatic content checks").
// The old reader took the FIRST switch inside an ancestor of the label: once the ancestor was the whole
// Settings section, that was a neighbour's switch (Allow comments/duet/stitch), so clicking it never turned
// the wanted check on and every hand-over failed content_check_not_set (2026-12-18, Tas/Mukena/Jas Hujan).
// Now the switch is the one on the label's own row: vertically closest to the label, to its right when the
// row offers one. Label wording variants TikTok uses are all accepted, descriptions next to the label too.
export const SWITCH_STATE = pattern => `(() => {
  const norm = t => String(t || '').replace(/\\s+/g, ' ').trim().toLowerCase();
  const shown = e => { if (!e || !e.isConnected) return false; const r = e.getBoundingClientRect(); const st = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) !== 0; };
  const label = [...document.querySelectorAll('div,span,label,p')]
    .filter(e => shown(e) && !e.closest('[role=dialog],[aria-modal=true]') && ${pattern}.test(norm(e.innerText)))
    .sort((a, b) => norm(a.innerText).length - norm(b.innerText).length)[0];
  if (!label) return null;
  const lr = label.getBoundingClientRect();
  const switches = [...document.querySelectorAll('[role=switch],input[type=checkbox],[class*=switch],[class*=Switch]')]
    .filter(e => shown(e) && !e.closest('[role=dialog],[aria-modal=true]'))
    // A wrapper and its inner knob both match: keep the outermost of each nest.
    .filter(e => ![...document.querySelectorAll('[role=switch],[class*=switch],[class*=Switch]')].some(o => o !== e && o.contains(e) && shown(o)));
  if (!switches.length) return null;
  const scored = switches.map(sw => { const r = sw.getBoundingClientRect();
    return { sw, r, dy: Math.abs((r.top + r.height / 2) - (lr.top + lr.height / 2)), right: r.left >= lr.left ? 0 : 1 }; })
    .sort((a, b) => a.dy - b.dy || a.right - b.right);
  const { sw, r } = scored[0];
  if (scored[0].dy > 120) return null; // no switch on this label's row: not verified, never a neighbour's
  const input = sw.matches('input') ? sw : sw.querySelector('input[type=checkbox]');
  const on = sw.getAttribute('aria-checked') === 'true' || sw.getAttribute('aria-pressed') === 'true'
    || sw.getAttribute('data-state') === 'checked' || sw.getAttribute('data-checked') === 'true'
    || (input && input.checked) || /(^|[-_ ])(checked|on|active)([-_ ]|$)/i.test(String(sw.className));
  sw.scrollIntoView({ block: 'center' });
  const c = sw.getBoundingClientRect();
  return { on: !!on, x: c.left + c.width / 2, y: c.top + c.height / 2, w: c.width, h: c.height,
    labelX: lr.left + lr.width / 2, labelY: lr.top + lr.height / 2 };
})()`;
export const AI_LABEL = SWITCH_STATE(String.raw`/^(ai-generated content|ai generated content|konten (buatan|yang (dibuat|dihasilkan)( oleh)?) ai|konten yang dihasilkan ai|konten ai|label (konten )?ai)(\b.*)?$/`);
export const CONTENT_CHECK = SWITCH_STATE(String.raw`/^(automatic content checks?|content checks?|copyright checks?|run a copyright check|pemeriksaan konten( otomatis)?|cek konten( otomatis)?|pemeriksaan hak cipta|cek hak cipta)(\b.*)?$/`);

// Turns one Settings switch on and reads it back: click the switch, accept its "Turn on" dialog, re-read.
// A click that changed nothing is retried on the label row itself (some TikTok switches only answer there).
async function turnSwitchOn(page, read, turnOnSelectors) {
  let state = await page.evaluate(read).catch(() => null);
  if (!state) { await clickIfVisible(page, SELECTORS.showMore, 5000); await pause(page, 800, 1500); state = await page.evaluate(read).catch(() => null); }
  for (let i = 0; i < 4 && state && !state.on; i++) {
    if (i === 2 && Number.isFinite(state.labelX)) await page.clickAt(state.labelX, state.labelY);
    else await clickFound(page, state);
    await pause(page, 900, 1600);
    if (await clickIfVisible(page, turnOnSelectors, 4000)) await pause(page, 900, 1600);
    state = await page.evaluate(read).catch(() => null);
  }
  return state;
}
export async function setAiLabel(page) {
  const state = await turnSwitchOn(page, AI_LABEL, SELECTORS.aiLabelTurnOn);
  if (!state?.on) throw new PostError("ai_label_not_set", { retry: true, step: "ai_label" });
}
export async function setContentChecks(page, dialogTurnedOn = false) {
  if (await clickIfVisible(page, SELECTORS.contentChecksTurnOn, 3000)) { dialogTurnedOn = true; await pause(page, 900, 1600); }
  const state = await turnSwitchOn(page, CONTENT_CHECK, SELECTORS.contentChecksTurnOn);
  // Verified means READ BACK ON. An accepted dialog with no visible
  // switch is not proof the check is active (Cak: pengecekan wajib
  // dicentang dan terverifikasi sebelum Schedule/Post).
  if (state?.on) return true;
  throw new PostError("content_check_not_set", { retry: true, step: "content_check" });
}

// THE COVER: the product photo (Menu Produk) uploaded as the video's cover in TikTok Studio. It never stops a post:
// if a step is not found, the dialog is closed again and TikTok's own cover (a frame of the video) stays.
// Returns "set", or the step where it stopped.
export async function setCover(page, coverPath) {
  try {
    if (!await clickIfVisible(page, SELECTORS.editCover, 8000)) return "edit_cover";
    await pause(page, 1500, 2500);
    if (!await page.find(SELECTORS.coverDialog).catch(() => null)) return "cover_dialog";
    await clickIfVisible(page, SELECTORS.coverUploadTab, 5000);
    await pause(page, 800, 1500);
    let set = false;
    for (let i = 0; i < 10 && !set; i++) { set = await page.setFile(SELECTORS.coverFileInput, coverPath).catch(() => false); if (!set) await page.sleep(1000); }
    if (!set) return await closeCover(page, "cover_file");
    await pause(page, 3000, 4500);
    let button = await page.find(SELECTORS.coverConfirm, true).catch(() => null);
    for (let i = 0; i < 20 && (!button || button.disabled); i++) { await page.sleep(1000); button = await page.find(SELECTORS.coverConfirm, true).catch(() => null); }
    if (!button || button.disabled) return await closeCover(page, "cover_confirm");
    await clickFound(page, button);
    for (let i = 0; i < 20; i++) {
      await page.sleep(1000);
      if (!await page.find(SELECTORS.coverDialog).catch(() => null)) return "set";
    }
    return await closeCover(page, "cover_saved");
  } catch { return await closeCover(page, "cover_error").catch(() => "cover_error"); }
}
async function closeCover(page, step) {
  if (await page.find(SELECTORS.coverDialog).catch(() => null)) {
    if (!await clickIfVisible(page, SELECTORS.coverCancel, 2000)) await page.press("Escape").catch(() => {});
    await pause(page, 800, 1500);
  }
  return step;
}

/**
 * @param {any} page
 * @param {{ videoPath: string, caption: string, coverPath?: string, onCover?: (result: string) => unknown, privacy?: string, product?: { id?: string, name?: string }, scheduleAt?: number, onStep?: (step: string) => unknown }} options
 */
export async function runPost(page, { videoPath, caption, coverPath, onCover = () => {}, privacy = "public", product, scheduleAt, username, onStep = () => {}, deadlineMs = POST_DEADLINE_MS }) {
  let step = "open";
  let aiVerified = false, checkVerified = false, coverVerified = false, productVerified = !(product?.id || product?.name);
  let postPressed = false;
  let learned = null;
  if (!page.deadlineAt) page.deadlineAt = clock(page) + deadlineMs;
  const mark = async name => { step = name; checkPostDeadline(page, name); await onStep(name); };
  try {
    await waitFor(page, SELECTORS.root, { timeoutMs: 45_000, step: "open" });
    await pause(page, 1500, 3000);
    await guard(page, "open");
    await sweepPopups(page).catch(() => 0);
    await clickIfVisible(page, SELECTORS.cookieBanner, 2000);
    await clickIfVisible(page, SELECTORS.splitWindowNotNow, 2000);
    // An unsaved earlier upload: Discard on the banner, then Discard again on the "Discard this video?" question.
    for (let i = 0; i < 3 && await clickIfVisible(page, SELECTORS.discardDraft, i ? 2500 : 2000); i++) await pause(page, 1200, 2000);
    await mark("upload");
    // The file goes straight into the page's file field (what "Select videos" opens), so no system dialog appears.
    let set = false;
    for (let i = 0; i < 30 && !set; i++) { set = await page.setFile(SELECTORS.fileInput, videoPath).catch(() => false); if (!set) await page.sleep(1000); }
    if (!set) throw new PostError("ui_changed_upload", { retry: true, step: "upload" });
    await waitFor(page, SELECTORS.processed, { timeoutMs: 180_000, step: "processing", every: 2000 });
    await mark("uploaded");
    await pause(page, 1500, 3500);
    const contentDialogOn = await clickIfVisible(page, SELECTORS.contentChecksTurnOn, 4000);
    if (contentDialogOn) await pause(page, 900, 1600);
    await clickIfVisible(page, SELECTORS.joyrideSkip, 3000);
    await clickIfVisible(page, SELECTORS.gotIt, 3000);
    await pause(page, 500, 1200);
    if (coverPath) {
      await mark("cover");
      const coverResult = await setCover(page, coverPath);
      await onCover(coverResult);
      // The locked cover is part of the brief: a failed cover retries
      // pre-Post instead of silently posting with TikTok's own frame.
      if (coverResult !== "set") throw new PostError("cover_not_set", { retry: true, step: "cover" });
      coverVerified = true;
      await pause(page, 500, 1200);
    }
    await sweepPopups(page).catch(() => 0);
    await mark("caption");
    await typeCaption(page, caption);
    await pause(page, 800, 1800);
    await mark("privacy");
    await setPrivacy(page, privacy);
    await pause(page, 800, 1800);
    if (product?.id || product?.name) { await mark("product"); learned = (await attachProduct(page, product))?.learned ?? null; productVerified = true; await pause(page, 1000, 2500); }
    await mark("ai_label");
    await setAiLabel(page); aiVerified = true;
    await mark("content_check");
    await setContentChecks(page, contentDialogOn); checkVerified = true;
    await sweepPopups(page).catch(() => 0);
    if (scheduleAt) { await mark("schedule"); await setSchedule(page, scheduleAt); await pause(page, 800, 1600); }
    await sweepPopups(page).catch(() => 0);
    // Final read-back right before Post/Schedule: both must still be active.
    let aiFinal = await page.evaluate(AI_LABEL).catch(() => null);
    if (!aiFinal?.on) { await setAiLabel(page); aiFinal = await page.evaluate(AI_LABEL).catch(() => null); }
    if (!aiFinal?.on) throw new PostError("ai_label_not_set", { retry: true, step: "ai_label" });
    aiVerified = true;
    let checkFinal = await page.evaluate(CONTENT_CHECK).catch(() => null);
    if (!checkFinal?.on) { await setContentChecks(page, contentDialogOn); checkFinal = await page.evaluate(CONTENT_CHECK).catch(() => null); }
    if (!checkFinal?.on) throw new PostError("content_check_not_set", { retry: true, step: "content_check" });
    checkVerified = true;
    // Final caption read-back: a re-render during product/label/schedule
    // steps must never let a shortened caption through (36/361 case).
    const finalCaption = await page.evaluate(READ_CAPTION).catch(() => "");
    if (!captionMatches(typeof finalCaption === "string" ? finalCaption : "", caption)) {
      await typeCaption(page, caption);
      const recheck = await page.evaluate(READ_CAPTION).catch(() => "");
      if (!captionMatches(typeof recheck === "string" ? recheck : "", caption))
        throw new PostError("caption_not_set", { retry: true, step: "caption",
          detail: `caption terbaca ${captionCharCount(recheck)} dari ${captionCharCount(caption)} karakter` });
    }
    await pause(page, 600, 1200);
    await guard(page, "before_post");
    await mark("post");
    let button = await waitFor(page, SELECTORS.post, { timeoutMs: 15_000, step: "post" });
    for (let i = 0; i < 60 && button.disabled; i++) { await page.sleep(2000); button = await waitFor(page, SELECTORS.post, { timeoutMs: 5000, step: "post" }); }
    if (button.disabled) throw new PostError("post_button_disabled", { retry: true, step: "post" });
    // A scheduled post's button says Schedule: if it still says Post, pressing it would publish NOW.
    // On a slow VPS the label flips seconds after the date/time fields are set, so wait for it.
    for (let i = 0; scheduleAt && i < 15 && !/schedul|jadwal/i.test(button.text ?? ""); i++) {
      await page.sleep(1000);
      button = await waitFor(page, SELECTORS.post, { timeoutMs: 5000, step: "post" });
    }
    if (scheduleAt && !/schedul|jadwal/i.test(button.text ?? "")) throw new PostError("schedule_unavailable", { step: "schedule_button" });
    postPressed = true;
    await clickFound(page, button);
  } catch (error) {
    // Anything failing at/after the Post/Schedule click may already have
    // published: never auto-retry it blind, verify in Studio first.
    if (postPressed) {
      const uncertain = new PostError("publication_uncertain", { step: "post" });
      uncertain.aiLabel = aiVerified; uncertain.contentCheck = checkVerified; uncertain.productVerified = productVerified;
      throw uncertain;
    }
    // Proof travels with the failure too: both switches were verified ON
    // before e.g. schedule_date failed, and the dashboard must show that.
    if (error instanceof PostError) { error.aiLabel = aiVerified; error.contentCheck = checkVerified; error.productVerified = productVerified; throw error; }
    const wrapped = new PostError("browser_step_failed", { retry: true, step });
    wrapped.aiLabel = aiVerified; wrapped.contentCheck = checkVerified; wrapped.productVerified = productVerified;
    throw wrapped;
  }
  // From here TikTok may have published the video: nothing is tried again by itself.
  try {
    await page.sleep(1500);
    // "Post now" (a content check still running) would publish at once: never pressed for a scheduled post.
    if (!scheduleAt) await clickIfVisible(page, SELECTORS.postNow, 5000);
    let sawScheduled = false;
    for (let i = 0; i < 60; i++) {
      if (scheduleAt && await page.find(SELECTORS.scheduled).catch(() => null)) { sawScheduled = true; break; }
      // A "posted" banner or the content list alone does NOT prove the post
      // was scheduled (it may have published now): for a scheduled post only
      // TikTok's scheduled confirmation counts, otherwise the outcome is
      // uncertain and the video is kept for review (audit 2026-12-18).
      if (!scheduleAt && await page.find(SELECTORS.posted).catch(() => null)) break;
      const url = await page.url().catch(() => "");
      if (!scheduleAt && /tiktokstudio\/content/.test(url)) break;
      if (await page.evaluate(CHECK_RATE_LIMIT).catch(() => false)) throw new PostError("rate_limited", { step: "confirm" });
      if (await page.evaluate(CHECK_CAPTCHA).catch(() => false)) throw new PostError("captcha_after_post", { step: "confirm" });
      if (i === 59) throw new PostError("publication_uncertain", { step: "confirm" });
      await page.sleep(1000);
    }
    // Proof for the dashboard: both switches were read back ON right before Post/Schedule.
    if (scheduleAt && !sawScheduled) throw new PostError("publication_uncertain", { step: "schedule_confirm" });
    if (scheduleAt) {
      // Scheduled proof: the row in TikTok's Scheduled list matching this
      // caption (+ product). The public link proof is claimed again after
      // the airtime (proof_pending), never assumed from the clock.
      let scheduledProof;
      if (username) {
        if (page.goto) await page.goto(CONTENT_URL).catch(() => {});
        await page.sleep(2500);
        await clickIfVisible(page, [{ text: "Scheduled" }, { text: "Terjadwal" }, { text: "Dijadwalkan" },
          { xpath: "//*[contains(@data-e2e,'scheduled') or contains(@href,'scheduled')]" }], 4000).catch(() => false);
        for (let i = 0; i < 6 && !scheduledProof; i++) {
          await page.sleep(2000);
          const text = await page.evaluate("document.body ? document.body.innerText : ''").catch(() => "");
          if (typeof text === "string" && presenceInText(text, captionNeedle(caption)))
            scheduledProof = { captionVerified: true,
              productVerified: productVerified && (!(product?.name) || presenceInText(text, String(product.name).slice(0, 60)) || /keranjang|shop|produk|product/.test(normProofText(text))) };
        }
        if (!scheduledProof) {
          const uncertain = new PostError("publication_uncertain", { step: "schedule_proof" });
          uncertain.aiLabel = aiVerified; uncertain.contentCheck = checkVerified; uncertain.productVerified = productVerified;
          throw uncertain;
        }
      }
      return { scheduled: true, aiLabel: aiVerified, contentCheck: checkVerified, coverVerified, ...(learned ? { learned } : {}),
        ...(username ? { productVerified, proof: scheduledProof } : {}) };
    }
    await page.sleep(3000);
    if (!username) return { aiLabel: aiVerified, contentCheck: checkVerified, coverVerified, ...(learned ? { learned } : {}) };
    if (page.goto) await page.goto(CONTENT_URL).catch(() => {});
    await page.sleep(2500);
    const proof = await openAndVerifyProof(page, { username, caption, product });
    if (!proofComplete(proof)) {
      const uncertain = new PostError("publication_uncertain", { step: "proof" });
      uncertain.aiLabel = aiVerified; uncertain.contentCheck = checkVerified;
      uncertain.productVerified = proof?.productVerified ?? productVerified;
      uncertain.proof = proof;
      throw uncertain;
    }
    return { aiLabel: aiVerified, contentCheck: checkVerified, coverVerified,
      productVerified: proof.productVerified, url: proof.url, proof, ...(learned ? { learned } : {}) };
  } catch (error) {
    if (error instanceof PostError) throw error;
    throw new PostError("publication_uncertain", { step: "confirm" });
  }
}

// ---------- tabs on a Chrome window (CDP port) ----------

const devtools = (port, path, method = "GET") => fetch(`http://127.0.0.1:${port}${path}`, { method, signal: AbortSignal.timeout(5000) });

async function openTab(port, url) {
  const response = await devtools(port, "/json/new?" + url, "PUT").catch(() => undefined);
  if (!response?.ok) throw new PostError("chrome_unreachable", { retry: true });
  return response.json();
}
const closeTab = (port, id) => devtools(port, "/json/close/" + id).catch(() => {});

async function keepDebug(dir, name, bytes) {
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, name), bytes);
    // Only the newest screenshots are kept.
    const files = await Promise.all((await readdir(dir)).map(async file => ({ file, time: (await stat(join(dir, file))).mtimeMs })));
    for (const old of files.sort((a, b) => b.time - a.time).slice(20)) await rm(join(dir, old.file), { force: true });
  } catch { /* a missing screenshot never hides the real error */ }
}

// Opens a new tab in the window on `port`, posts, and closes the tab again (Flow's tab is left as it was).
// `locate`, `learned`, `onAdapt`: see adaptable() (finding a moved element again with Gemini).
export async function postToTikTok({ port, videoPath, caption, privacy, product, scheduleAt, username, coverPath, jobId = "post", debugDir, log = () => {}, locate, learned, onAdapt }) {
  const tab = await openTab(port, UPLOAD_URL);
  let cdp;
  try {
    cdp = await connect(tab.webSocketDebuggerUrl);
    await cdp.call("Page.enable");
    await cdp.call("Runtime.enable");
    await cdp.call("Page.bringToFront").catch(() => {});
    const page = cdpPage(cdp);
    if (locate) adaptable(page, { locate, learned, onAdapt: async result => {
      log(result.ok ? `TikTok: tampilan berubah di langkah ${result.step}; elemen ditemukan lagi ("${result.text ?? ""}")` : `TikTok: tampilan berubah di langkah ${result.step}; elemen tidak ditemukan (${result.reason})`);
      await onAdapt?.(result);
    } });
    try {
      // A cover that could not be set is logged with a screenshot; the post goes on with TikTok's own cover.
      const onCover = async result => {
        if (result === "set") return log("TikTok: cover = foto produk");
        log("TikTok: cover foto produk tidak terpasang (" + result + "), memakai cover bawaan TikTok");
        if (debugDir) await keepDebug(debugDir, `${jobId.slice(0, 8)}-${result}.png`, await page.screenshot().catch(() => Buffer.alloc(0)));
      };
      return await runPost(page, { videoPath, caption, coverPath, onCover, privacy, product, scheduleAt, username, onStep: step => log("TikTok: " + step) });
    } catch (error) {
      if (error?.detail) log("TikTok: " + error.detail);
      if (debugDir) await keepDebug(debugDir, `${jobId.slice(0, 8)}-${error?.step ?? "error"}.png`, await page.screenshot().catch(() => Buffer.alloc(0)));
      throw error;
    }
  } finally {
    cdp?.close();
    // The tab is closed after a short wait, so an upload TikTok is still finishing is not cut off.
    await new Promise(resolve => setTimeout(resolve, 4000));
    await closeTab(port, tab.id);
  }
}

// ---------- anti-double-post verification ----------
// A post whose outcome is uncertain (Post pressed, confirmation unread, or
// the connector restarted halfway) is checked against TikTok Studio before
// any repost: the caption's first line is searched in the content list and
// the scheduled list. Found settles it without a repost; absent (both lists
// loaded and searched) requeues it; anything unreadable is "unknown" and
// the server backs off and checks again — never a blind repost.
export const CONTENT_URL = "https://www.tiktok.com/tiktokstudio/content";
export async function checkTikTokPresence({ port, caption, username, product, proofOnly = false, log = () => {} }) {
  const needle = captionNeedle(caption);
  if (needle.length < 12) return { outcome: "unknown" };
  const tab = await openTab(port, CONTENT_URL);
  let cdp;
  try {
    cdp = await connect(tab.webSocketDebuggerUrl);
    await cdp.call("Page.enable");
    await cdp.call("Runtime.enable");
    await cdp.call("Page.bringToFront").catch(() => {});
    const page = cdpPage(cdp);
    const readList = async () => {
      for (let i = 0; i < 15; i++) {
        await page.sleep(2000);
        if (await page.evaluate(CHECK_LOGIN).catch(() => false)) return null;
        const text = await page.evaluate("document.body ? document.body.innerText : ''").catch(() => "");
        if (typeof text === "string" && text.length > 200) return text;
      }
      return null;
    };
    const postedText = await readList();
    if (postedText === null) return { outcome: "unknown" };
    if (presenceInText(postedText, needle)) {
      // Found is only proof once the matching row's video is opened and
      // account/caption/product/AI label read back from that page.
      const proof = await openAndVerifyProof(page, { username, caption, product });
      if (!proofComplete(proof)) {
        log("TikTok: video ditemukan di daftar tetapi bukti link belum lengkap, dicek lagi otomatis");
        return { outcome: "unknown", proof };
      }
      log("TikTok: bukti link video terverifikasi dibuka, tidak diposting ulang");
      return { outcome: "found_posted", url: proof.url, proof };
    }
    // Scheduled list: its tab/filter, when Studio shows one. A proof-only
    // claim past airtime must not settle as scheduled: it stays unknown
    // until the public video link can be opened (never a repost).
    const clicked = await clickIfVisible(page, [
      { text: "Scheduled" }, { text: "Terjadwal" }, { text: "Dijadwalkan" },
      { xpath: "//*[contains(@data-e2e,'scheduled') or contains(@href,'scheduled')]" }], 4000);
    if (!clicked) return { outcome: "unknown" }; // scheduled list unproven: absent would risk a double post
    {
      const scheduledText = await readList();
      if (scheduledText !== null && presenceInText(scheduledText, needle)) {
        if (proofOnly) return { outcome: "unknown" };
        log("TikTok: video uncertain ditemukan di daftar terjadwal, tidak diposting ulang");
        return { outcome: "found_scheduled", proof: { captionVerified: true,
          productVerified: !(product?.name) || presenceInText(scheduledText, String(product.name).slice(0, 60)) } };
      }
      if (scheduledText === null) return { outcome: "unknown" };
    }
    log("TikTok: video uncertain tidak ditemukan, aman diposting ulang otomatis");
    return { outcome: "absent" };
  } catch {
    return { outcome: "unknown" };
  } finally {
    cdp?.close();
    await closeTab(port, tab.id);
  }
}

// MAINTENANCE PROBE: opens TikTok Studio's upload page in a new tab, checks that it is usable and closes the tab again,
// without uploading anything. { login: false } (signed out), { captcha: true }, or { upload, select } (the video field
// and its button were found). Only the upload page can be checked like this: the form after it appears only once a
// video is uploaded, so its changes are found (and adapted to) during a real post.
export async function probeUploadPage(port, { waitMs = 45_000 } = {}) {
  const tab = await openTab(port, UPLOAD_URL);
  let cdp;
  try {
    cdp = await connect(tab.webSocketDebuggerUrl);
    await cdp.call("Runtime.enable");
    const page = cdpPage(cdp);
    const until = Date.now() + waitMs;
    let state = null;
    while (Date.now() < until) {
      await page.sleep(3000);
      if (await page.evaluate(CHECK_LOGIN).catch(() => false)) return { login: false };
      if (await page.evaluate(CHECK_CAPTCHA).catch(() => false)) return { login: true, captcha: true };
      const upload = !!await page.find(SELECTORS.fileInput).catch(() => null);
      const select = !!await page.find(SELECTORS.selectVideos).catch(() => null);
      state = { login: true, upload, select };
      if (upload) break;
    }
    return state ?? { login: true, upload: false, select: false };
  } finally {
    cdp?.close();
    await closeTab(port, tab.id);
  }
}

// Which TikTok account is signed in to the window on `port`: { loggedIn, username?, displayName? }. Reads it from a
// TikTok tab that is already open, else from a tab it opens and closes again. Reads nothing but the public username.
export const READ_ACCOUNT = `(async () => {
  if (/\\/login/.test(location.pathname)) return { loggedIn: false };
  try {
    const r = await fetch('/passport/web/account/info/?aid=1988', { credentials: 'include' });
    const d = (await r.json()).data;
    if (d && (d.username || d.unique_id)) return { loggedIn: true, username: d.username || d.unique_id, displayName: d.screen_name || d.name || undefined };
  } catch {}
  try {
    const s = document.getElementById('__UNIVERSAL_DATA_FOR_REHYDRATION__');
    const u = s && JSON.parse(s.textContent).__DEFAULT_SCOPE__['webapp.app-context'].user;
    if (u && u.uniqueId) return { loggedIn: true, username: u.uniqueId, displayName: u.nickName || undefined };
  } catch {}
  const m = [...document.querySelectorAll('a[href*="/@"]')].map(e => /\\/@([A-Za-z0-9_.]{2,24})/.exec(e.getAttribute('href') || '')).find(Boolean);
  if (m) return { loggedIn: true, username: m[1] };
  return { loggedIn: document.querySelector('[data-e2e=top-login-button]') ? false : null };
})()`;
export async function readTikTokAccount(port) {
  const list = await devtools(port, "/json/list").then(r => r.json()).catch(() => []);
  const existing = list.find(item => item.type === "page" && /^https:\/\/www\.tiktok\.com\//.test(item.url));
  const tab = existing ?? await openTab(port, "https://www.tiktok.com/tiktokstudio/upload?from=webapp");
  try {
    if (!existing) await new Promise(resolve => setTimeout(resolve, 9000));
    const cdp = await connect(tab.webSocketDebuggerUrl);
    try {
      const { result } = await cdp.call("Runtime.evaluate", { expression: READ_ACCOUNT, returnByValue: true, awaitPromise: true }, 20_000);
      const value = result?.value ?? {};
      return { loggedIn: value.loggedIn ?? null, username: typeof value.username === "string" && /^[A-Za-z0-9_.]{2,24}$/.test(value.username) ? value.username : undefined,
        displayName: typeof value.displayName === "string" ? value.displayName.slice(0, 80) : undefined };
    } finally { cdp.close(); }
  } finally { if (!existing) await closeTab(port, tab.id); }
}
