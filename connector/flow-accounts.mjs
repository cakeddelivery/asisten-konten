// Several Google accounts in ONE Chrome window, so twenty accounts need two windows, not twenty browsers.
//
// How an account is chosen: Google numbers every account signed in to a window, and Flow serves each of them
// at its own address (/u/0/ is written without a number, then /u/1/, /u/2/, ...). So the window is put on an
// account simply by opening that address: nothing is clicked, so no account can ever be picked by mistake.
// (Flow's "Switch account" link opens Google's chooser, which only accepts real mouse events; the addresses
// need neither.)
//
// Pure CDP (no dependencies): Node >= 22 ships fetch and WebSocket.

import { FLOW_BALANCE_FRESH_MS } from "./flow-scan-schedule.mjs";
import { SAFE_POPUP_SWEEP, UI_FINGERPRINT } from "./ui-watch.mjs";

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function listTabs(port) {
  return fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(3000) })
    .then(response => response.json())
    .then(tabs => (Array.isArray(tabs) ? tabs : []).filter(tab => tab.type === 'page'));
}

// A window whose Flow page is Flow's public /about page, or whose tab is on Google's sign-in pages: nobody is signed in
// yet, or someone is signing in right now. Such a window is left exactly as it is.
export async function signInPending(port) {
  return (await listTabs(port)).some(tab => /^https:\/\/flow\.google\.com\/about(?:[/?#]|$)/.test(tab.url ?? '') || /^https:\/\/accounts\.google\.com\//.test(tab.url ?? ''));
}

// Closes every Flow tab that sits on one of Google's gates (age/consent). The pilot picks a Flow tab by host alone,
// so a gate tab left open in the window makes the pilot render there and report "no project is open" although the
// connector put another tab inside a project. A gate tab can never become a working page by itself, so closing it
// loses nothing. Returns how many were closed.
export async function closeGateTabs(port) {
  let closed = 0;
  const pages = await listTabs(port);
  // The last tab is never closed: Chrome on Linux exits with its last window, and a window that is signed out of
  // Google shows only Flow's /about page (seen on a fresh VPS profile: Chrome quit minutes after every start).
  const gates = pages.filter(isGate);
  if (gates.length === pages.length) gates.pop();
  for (const tab of gates) {
    const ok = await fetch(`http://127.0.0.1:${port}/json/close/${tab.id}`, { signal: AbortSignal.timeout(3000) })
      .then(response => response.text()).then(text => text.trim() === 'Target is closing').catch(() => false);
    if (ok) closed++;
  }
  return closed;
}

// A Flow address, but not one of Google's gates: an age-restricted page ("You must be 18 or older") lives on the same
// host and has no account panel and no project, so treating it as a Flow tab made every switch land on it and
// every job fail with flow_not_ready.
const isGate = tab => /^https:\/\/flow\.google\.com\/(?:age-restricted|about|unsupported)(?:[/?#]|$)/.test(tab.url ?? '');
const isFlow = tab => /^https:\/\/flow\.google\.com/.test(tab.url ?? '') && !isGate(tab);

// One CDP session on one tab. Every call is a request with its own id, answered whenever it arrives.
function session(tab) {
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  return new Promise((resolve, reject) => {
    ws.onopen = () => resolve({
      call(method, params = {}) {
        return new Promise((ok, fail) => {
          const id = Math.floor(Math.random() * 1e9);
          const timer = setTimeout(() => fail(Error('cdp_timeout')), 30000);
          ws.addEventListener('message', function onMessage(event) {
            const message = JSON.parse(event.data);
            if (message.id !== id) return;
            clearTimeout(timer);
            ws.removeEventListener('message', onMessage);
            message.error ? fail(Error(message.error.message)) : ok(message.result);
          });
          ws.send(JSON.stringify({ id, method, params }));
        });
      },
      async eval(expression) {
        const { result } = await this.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
        if (result?.subtype === 'error') throw Error(String(result.description ?? 'page_script_error').split('\n')[0]);
        return result?.value;
      },
      close() { ws.close(); },
    });
    ws.onerror = () => reject(Error('cdp_unreachable'));
    // A tab that never answers (frozen, or Chrome busy) must not hold the whole inspection cycle forever.
    setTimeout(() => { if (ws.readyState !== WebSocket.OPEN) { try { ws.close(); } catch {} reject(Error('cdp_unreachable')); } }, 10000);
  });
}

// Runs `run(cdp)` on the tab and always closes the session, so a failure never leaves one hanging.
async function onTab(tab, run) {
  const cdp = await session(tab);
  try { return await run(cdp); } finally { cdp.close(); }
}

// The account button on the Flow page, matched by its accessible name. "Account details" is a DIV, not a button,
// and the page is often in Indonesian, where it reads "Detail akun": both are accepted.
const FIND_ACCOUNT_BUTTON = `[...document.querySelectorAll('[role=button],button,[aria-label]')].find(e => /^(Account details|Detail akun)$/.test((e.getAttribute('aria-label') ?? '').trim()))`;

// Newer Flow pages (seen 2026-12-04 on a VPS profile) have no "Account details" panel at all: the account is shown
// by Google's own bar, an avatar link labelled "Google Account: Name (email)" (Indonesian: "Akun Google: ..."),
// sometimes followed by ", Important account alert". Clicking it opens Google's account popup, which says
// nothing about Flow credits, so it is only read, never clicked.
const FIND_GOOGLE_AVATAR = `[...document.querySelectorAll('a[aria-label],[role=button][aria-label]')].find(e => /^(Google Account|Akun Google):/.test((e.getAttribute('aria-label') ?? '').trim()))`;

// The balance link reads "50 Google Flow credits" in English and "50 kredit Google Flow" in Indonesian.
const CREDIT_LINK = `[...document.querySelectorAll('a,button,[role=button],[role=menuitem],div,span')].find(e => /Google Flow credits|kredit.*Flow|Flow.*kredit/i.test(e.innerText ?? '') && (e.innerText ?? '').length < 80)`;

// Reads the account panel of the page it runs on: who is signed in and how many credits are left. Opens the
// panel, reads it, closes it. Returns a JSON string.
export const READ_PANEL = `(async () => {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const name = e => (e.getAttribute('aria-label') ?? '').trim();
  const btn = ${FIND_ACCOUNT_BUTTON};
  if (!btn) {
    // Newer layout: the account is read from Google's avatar; the balance only when the page itself shows it
    // (inside a project, for instance). Unknown credits are left null: the pilot still checks the balance
    // before every render and refuses one the account cannot pay for.
    const avatar = ${FIND_GOOGLE_AVATAR};
    const account = avatar ? (name(avatar).match(/[\\w.+-]+@[\\w-]+\\.[\\w.]+/) ?? [])[0] ?? null : null;
    if (!account) return JSON.stringify({ state: 'NO_ACCOUNT_BUTTON', href: location.href });
    const page = (document.body?.innerText ?? '').replace(/\\s+/g, ' ');
    const labels = [...document.querySelectorAll('[aria-label]')].map(e => e.getAttribute('aria-label')).join(' ');
    const shown = page.match(/(\\d[\\d.,]*)\\s*(?:Google Flow\\s*)?credits\\b/i) ?? page.match(/(\\d[\\d.,]*)\\s*kredit\\b/i)
      ?? page.match(/credits?\\s*[:\u2022]?\\s*(\\d[\\d.,]*)/i) ?? page.match(/kredit\\s*[:\u2022]?\\s*(\\d[\\d.,]*)/i)
      ?? labels.match(/(\\d[\\d.,]*)\\s*(?:Google Flow\\s*)?(?:credits|kredit)\\b/i);
    const n = shown ? Number(shown[1].replace(/[^0-9]/g, '')) : NaN;
    const daily = page.match(/Credits refresh daily at (\\d{1,2}:\\d{2}\\s?(?:AM|PM))/i);
    const dated = page.match(/Resets ([A-Z][a-z]{2} \\d{1,2} at \\d{1,2}:\\d{2}\\s?(?:AM|PM))/i);
    return JSON.stringify({ state: 'READY', layout: 'google-bar', credits: Number.isNaN(n) ? null : n,
      refresh: daily?.[1] ?? dated?.[1] ?? null, refreshKind: daily ? 'daily' : dated ? 'date' : null, account, href: location.href });
  }
  // Click the profile first and let the panel settle: the credit shown
  // before the click (or in the first paint) can be a remembered figure;
  // only the panel after the click, stable across two reads, is realtime
  // (owner order 2026-12-19). Not too fast: ~0.8 s settle, then poll.
  btn.click();
  await wait(800);
  let link = null, lastText = null, stable = 0;
  for (let i = 0; i < 20 && stable < 2; i++) {
    await wait(400);
    link = ${CREDIT_LINK};
    const text = link ? (link.innerText || '').replace(/\s+/g, ' ').trim() : null;
    stable = text && text === lastText ? stable + 1 : 0;
    lastText = text;
  }
  const panel = link ? link.closest('[role=dialog],[role=menu],cdk-overlay-container,mat-mdc-menu-panel') : null;
  const text = panel ? (panel.innerText || '').replace(/\\s+/g, ' ') : '';
  // English pages name the button "Close account panel", Indonesian ones "Tutup". Left open, the panel hides the rest
  // of the page from the pilot (its buttons are found by role), so Escape closes it when no button matched.
  const close = panel ? [...panel.querySelectorAll('button,[role=button]')].find(e => /^(close( account panel)?|tutup( panel akun)?)$/i.test(name(e))) : null;
  if (close) close.click();
  else document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
  await wait(300);
  if (!link) {
    // No credit link must not lose WHO is signed in: without the email the
    // server sanitizer drops the account row and the VPS account vanishes
    // from the panel ("akun VPS belum pernah terbaca").
    const avatar = ${FIND_GOOGLE_AVATAR};
    const account = (text.match(/[\w.+-]+@[\w-]+\.[\w.]+/) ?? [])[0]
      ?? (avatar ? (name(avatar).match(/[\w.+-]+@[\w-]+\.[\w.]+/) ?? [])[0] ?? null : null);
    return JSON.stringify({ state: 'NO_CREDIT_LINK', credits: null, account, href: location.href });
  }
  // Parse only the number beside credits/kredit, never every digit in the
  // link (refresh times etc. glued on: 50 + 9:33 -> 50933, 2026-12-19).
  const creditMatch = (link.innerText || '').match(/(\d[\d.,]*)\s*(?:Google Flow\s*)?(?:credits|kredit)\b/i)
    ?? (link.innerText || '').match(/(?:credits|kredit)\s*[:\u2022]\s*(\d[\d.,]*)/i);
  const n = creditMatch ? Number(creditMatch[1].replace(/[^0-9]/g, '')) : NaN;
  // The refill time is worded "Credits refresh daily at 11:21 AM" while credits remain and "Resets Dec 1 at 3:49 PM"
  // once they are used up (so the next refill is a date, not daily).
  const daily = text.match(/Credits refresh daily at (\\d{1,2}:\\d{2}\\s?(?:AM|PM))/i);
  const dated = text.match(/Resets ([A-Z][a-z]{2} \\d{1,2} at \\d{1,2}:\\d{2}\\s?(?:AM|PM))/i);
  return JSON.stringify({ state: Number.isNaN(n) ? 'NO_CREDIT_LINK' : 'READY', credits: Number.isNaN(n) ? null : n,
    refresh: daily?.[1] ?? dated?.[1] ?? null, refreshKind: daily ? 'daily' : dated ? 'date' : null,
    account: (text.match(/[\\w.+-]+@[\\w-]+\\.[\\w.]+/) ?? [])[0] ?? null, href: location.href });
})()`;

// The account number Google gives an account in this window, from the page's own address: /u/0/ is written
// without a number. Null when the address is not an account's (a sign-in page, for instance).
export function authUserOf(url) {
  const match = /\/u\/(\d+)\//.exec(url ?? '');
  return match ? Number(match[1]) : /flow\.google\.com\/(?:project\/|\?|$)/.test(url ?? '') ? 0 : null;
}

// Closes what sits over a Flow page: the account panel (opened to read the balance) and an open menu. While the
// account panel shows, Flow hides the rest of the page from screen readers, so the pilot cannot find its own buttons
// ("Settings trigger") and the render fails before anything is generated. Returns true when something was closed.
export const CLOSE_OVERLAYS = `(() => {
  const label = e => (e.getAttribute('aria-label') ?? e.innerText ?? '').replace(/\\s+/g, ' ').trim();
  // Flow's free bonus ("Claim 20 Flow credits" after a streak) is taken, not closed: closing it may forfeit it.
  const claim = [...document.querySelectorAll('[role=dialog] button,[role=dialog] [role=button],.cdk-overlay-container button')]
    .find(e => /^(claim|klaim)\\b.*(credit|kredit)/i.test(label(e)));
  if (claim) { claim.click(); return true; }
  const button = [...document.querySelectorAll('[role=dialog] button,[role=dialog] [role=button],[role=menu] button,[role=menu] [role=button],.cdk-overlay-container button')]
    .find(e => /^(close account panel|close|tutup|tutup panel akun|got it|mengerti|dismiss|not now|lain kali|skip|lewati|no thanks|maybe later|nanti saja|ok|oke)$/i.test(label(e)));
  if (button) { button.click(); return true; }
  const backdrop = document.querySelector('.cdk-overlay-backdrop.cdk-overlay-backdrop-showing');
  if (backdrop) { backdrop.click(); return true; }
  if (document.querySelector('[role=dialog],[role=menu]')) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true })); return true; }
  return false;
})()`;
// Structural fingerprint of the Flow tab and of a TikTok Studio tab (if one
// is open) in this window, for the every-minute UI watch (ui-watch.mjs).
// Read-only: nothing is clicked, navigated or typed.
export async function uiFingerprints(port) {
  const tabs = await listTabs(port).catch(() => []);
  const pick = test => tabs.find(tab => test(tab.url ?? ''));
  const read = async tab => tab ? await onTab(tab, cdp => cdp.eval(UI_FINGERPRINT)).catch(() => null) : null;
  const [flow, tiktok] = await Promise.all([
    read(pick(url => /^https:\/\/flow\.google\.com/.test(url) && !/\/(?:age-restricted|about|unsupported)(?:[/?#]|$)/.test(url))),
    read(pick(url => /^https:\/\/(?:www\.)?tiktok\.com\/(?:tiktokstudio|upload)/.test(url))),
  ]);
  return { flow: Array.isArray(flow) ? flow : null, tiktok: Array.isArray(tiktok) ? tiktok : null };
}
// Close allow-listed announcement popups on the Flow/TikTok tabs while the
// machine is idle, so a popup never sits blocking the next render/post.
export async function sweepSafePopups(port) {
  const tabs = await listTabs(port).catch(() => []);
  const targets = tabs.filter(tab => /^https:\/\/(flow\.google\.com|(?:www\.)?tiktok\.com\/(?:tiktokstudio|upload))/.test(tab.url ?? ''));
  const closed = [];
  for (const tab of targets) {
    const label = await onTab(tab, cdp => cdp.eval(SAFE_POPUP_SWEEP)).catch(() => null);
    if (label) closed.push(String(label).slice(0, 40));
  }
  return closed;
}
export async function closeOverlays(port) {
  let closed = false;
  for (const { tab } of await flowTabs(port)) {
    for (let i = 0; i < 4; i++) {
      if (!(await onTab(tab, cdp => cdp.eval(CLOSE_OVERLAYS)).catch(() => false))) break;
      closed = true;
      await sleep(1000);
    }
  }
  return closed;
}

// Every Flow tab in the window, each with the account number its address says.
export async function flowTabs(port) {
  return (await listTabs(port)).filter(isFlow)
    .map(tab => ({ tab, authUser: authUserOf(tab.url) })).filter(item => item.authUser !== null);
}

// Duplicate Flow tabs (seen on the VPS 2026-12-17: two Flow tabs in one
// window) break everything downstream: the pilot picks a Flow tab by host
// alone and lands on the home tab while the other tab sits in a project
// ("no project is open", balance unreadable), and each extra tab is Chrome
// load on a 4 GB machine. Keep the tab that is inside a project (else the
// first) and close the other Flow tabs. Sign-in/gate tabs are not Flow
// tabs here and are never touched. Returns how many were closed.
export async function closeDuplicateFlowTabs(port) {
  const tabs = await flowTabs(port);
  if (tabs.length < 2) return 0;
  const keep = tabs.find(item => /\/project\//.test(item.tab.url ?? '')) ?? tabs[0];
  let closed = 0;
  for (const item of tabs) {
    if (item.tab.id === keep.tab.id) continue;
    const ok = await fetch(`http://127.0.0.1:${port}/json/close/${item.tab.id}`, { signal: AbortSignal.timeout(3000) })
      .then(response => response.text()).then(text => text.trim() === 'Target is closing').catch(() => false);
    if (ok) closed++;
  }
  return closed;
}

// Reads one Flow tab's account panel and returns it as an object.
const readOn = (tab, expression = READ_PANEL) => onTab(tab, cdp => cdp.eval(expression).then(JSON.parse));

// Which account Flow is signed in as in the window, with its balance: { authUser, account, credits, ... }.
// Reads the first Flow tab. Undefined when the window has no Flow tab open.
export async function readActiveAccount(port) {
  const tabs = await flowTabs(port);
  // The balance only shows inside a project: prefer that tab over a home tab.
  const first = tabs.find(item => /\/project\//.test(item.tab.url ?? '')) ?? tabs[0];
  return first ? { ...(await readOn(first.tab, READ_PANEL)), authUser: first.authUser } : undefined;
}

// Brings a tab to an account's Flow address and waits until the page has loaded and its account panel can be
// read. A page is only readable once it has finished loading: read too early, the panel opens on a half-built
// page and never shows its balance.
async function gotoAccount(port, tab, authUser, deadline = Infinity) {
  await onTab(tab, cdp => cdp.call('Page.navigate', { url: flowUrl(authUser) })).catch(() => {});
  let state;
  for (let i = 0; i < 30; i++) {
    if (Date.now() > deadline) return { state: 'SCAN_TIMEOUT', href: tab.url };
    await sleep(700);
    // After a redirect the tab has a new address (a sign-in page when this account is not signed in).
    const current = (await listTabs(port)).find(item => item.id === tab.id);
    if (!current) return undefined;
    // A sign-in page is not the only dead end: Google's age gate ("You must be 18 or older") sits on flow.google.com
    // itself, and an account stuck there can never render.
    if (isGate(current)) return { state: 'AGE_RESTRICTED', href: current.url };
    if (!isFlow(current)) return { state: 'NEEDS_LOGIN', href: current.url };
    const { result } = await onTab(current, cdp => cdp.call('Runtime.evaluate', { expression: `JSON.stringify({ ready: document.readyState, button: !!(${FIND_ACCOUNT_BUTTON}) || !!(${FIND_GOOGLE_AVATAR}) })`, returnByValue: true })).catch(() => ({ result: { value: '{}' } }));
    const page = JSON.parse(result?.value ?? '{}');
    if (page.ready !== 'complete' || !page.button) continue;
    state = await readOn(current, READ_PANEL).catch(() => state);
    if (state && state.state !== 'NO_ACCOUNT_BUTTON') return state;
  }
  return state;
}

const flowUrl = authUser => 'https://flow.google.com' + (authUser ? `/u/${authUser}` : '') + '/?hl=en';

// Brings the window from an account's home page INTO a project. The pilot refuses to render on the home page
// ("Signed in, but no project is open"), which is what made every job fail with flow_not_ready whenever an account
// switch landed there. An account with projects has its first one opened; an account without one gets a new
// project (creating a project is free: nothing is generated here). Returns true once the tab is in the account's
// own project, with the "What's new" dialog dismissed.
// What the last call did, in words, for the maintenance report: where the tab was, which project it tried and
// where the tab ended up (Flow may send a project address back to the home page).
export const lastOpen = { steps: [] };
const short = url => String(url ?? '').replace(/^https:\/\//, '').replace(/[?#].*$/, '').replace(/\/project\/([0-9a-f]{8})[0-9a-f-]+/i, '/project/$1…');
export async function openFirstProject(port, authUser, options = {}) {
  lastOpen.steps = [];
  let done = await openProject(port, authUser, options).catch(error => { lastOpen.steps.push('error ' + String(error?.message ?? error).slice(0, 40)); return false; });
  // expectedAccount was accepted from callers but never read (review
  // 2026-12-24): a project address without /u/N/ is accepted because Flow
  // strips the segment, so a bounce to the DEFAULT account's project
  // passed as this account's. Verify the panel identity before success;
  // a proven mismatch is failure, an unreadable panel is not (the caller
  // re-reads the balance/account itself).
  if (done && options.expectedAccount) {
    const inside = await readActiveAccount(port).catch(() => undefined);
    if (inside?.account && String(inside.account).toLowerCase() !== String(options.expectedAccount).toLowerCase()) {
      lastOpen.steps.push('proyek akun lain terbuka, ditolak');
      done = false;
    }
  }
  const end = (await flowTabs(port).catch(() => []))[0]?.tab.url;
  lastOpen.steps.push((done ? 'ok di ' : 'berakhir di ') + (end ? short(end) : 'tanpa tab Flow'));
  return done;
}
async function openProject(port, authUser, { create = true, deadline = Infinity, expectedAccount = null } = {}) {
  await closeDuplicateFlowTabs(port).catch(() => 0);
  const first = (await flowTabs(port))[0];
  if (!first) { lastOpen.steps.push('tidak ada tab Flow'); return false; }
  lastOpen.steps.push('dari ' + short(first.tab.url));
  // The account number of the address (u/0 is written without a number), so the project is opened FOR that account
  // and never for the window's default one.
  const account = Number.isInteger(authUser) ? authUser : first.authUser ?? 0;
  // Flow may strip the /u/N/ segment (it does for the default account, and a
  // project opened from the Projects tab keeps the account it belongs to),
  // so a project address without /u/N/ is accepted and the account identity
  // is verified from the panel by the caller. A project address carrying a
  // DIFFERENT /u/M/ is never accepted.
  const inOwnProject = tab => {
    const url = tab.url ?? '';
    if (!/\/project\//.test(url)) return false;
    const segment = /\/u\/(\d+)\//.exec(url);
    return !segment || Number(segment[1]) === account;
  };
  const anyInProject = async () => (await flowTabs(port).catch(() => [])).find(item => inOwnProject(item.tab));
  // The account panel is opened to read the balance and its own close button does not always work; left open it
  // covers the page and "New project" would be clicked underneath it.
  const CLOSE_PANEL = `(() => { const b = [...document.querySelectorAll('[role=dialog] button,[role=dialog] [role=button],[role=menu] button,[role=menu] [role=button]')]
    .find(e => /^(close account panel|close|tutup)$/i.test((e.getAttribute('aria-label') ?? e.innerText ?? '').replace(/\\s+/g,' ').trim())); if (!b) return false; b.click(); return true; })()`;
  // A project (new or not) can open with a "What's new / Get started" dialog over the page; it hides the asset
  // list the pilot needs.
  const DISMISS = `(() => { const b = [...document.querySelectorAll('[role=dialog] button,[role=dialog] [role=button]')]
    .find(e => /^(get started|got it|tutup|close|skip|continue|mulai|mengerti)$/i.test((e.getAttribute('aria-label') ?? e.innerText ?? '').replace(/\\s+/g,' ').trim())); if (!b) return false; b.click(); return true; })()`;
  const clickUntilGone = async (tab, expression) => {
    for (let i = 0; i < 3; i++) {
      if (!(await onTab(tab, cdp => cdp.eval(expression)).catch(() => false))) break;
      await sleep(500);
    }
  };
  if (inOwnProject(first.tab)) { await clickUntilGone(first.tab, DISMISS); return true; }
  await clickUntilGone(first.tab, CLOSE_PANEL);
  await clickUntilGone(first.tab, DISMISS);
  // Project links on the page, best first. The newer Flow home shows
  // showcase/example cards that also link to /project/<id>: opening one
  // under /u/N/ bounces straight back home, which is what made every VPS
  // account report "proyek Flow tidak bisa dibuka" (2026-12-17). Links
  // whose own address already carries this account's /u/N/ come first, then
  // plain /project/ links; showcase wording is excluded outright.
  const PROJECT_LINKS = `(() => {
    const seen = new Set(); const out = [];
    for (const a of document.querySelectorAll('a[href*="/project/"]')) {
      const r = a.getBoundingClientRect();
      if (!r.width || !r.height) continue; // hidden feed/panel links are not the account's list
      const href = a.getAttribute('href') ?? '';
      const id = /\\/project\\/([0-9a-f-]{36})/i.exec(href)?.[1];
      if (!id || seen.has(id)) continue;
      const text = (a.innerText ?? '').replace(/\\s+/g, ' ').trim();
      if (/introducing|meet the|explore|example|contoh|showcase/i.test(text)) continue;
      seen.add(id);
      out.push({ id, own: href.includes('/u/${account}/'), text: text.slice(0, 60) });
    }
    return JSON.stringify(out.sort((x, y) => Number(y.own) - Number(x.own)).slice(0, 4));
  })()`;
  // "New project" in every wording Flow has used, including icon-plus-label
  // buttons whose accessible name is just "Create"/"Buat". Returns the
  // element centre so the click can go through real CDP mouse events:
  // synthetic .click() is ignored by some Flow buttons.
  // Label from aria-label AND visible text AND title combined: Flow's home
  // button may carry an aria-label that differs from its text, or be an
  // icon-only "+" (audit 2026-12-18: "Hi Asko!" home, no button found).
  // The newer home ("Hi Asko! What should we create?", 2026-12-18) has no
  // "New project" button at all: its entry points are "Create video" /
  // "Create image" cards. Clicking a card opens a fresh project editor; it
  // generates nothing (no prompt is ever submitted here). Video first: the
  // pilot renders video. Ranked below a real New-project button.
  const NEW_PROJECT = `(() => { const labels = e => [e.getAttribute('aria-label'), e.innerText, e.getAttribute('title')].filter(Boolean).map(v => v.replace(/\\s+/g,' ').trim());
    const rank = e => { const ls = labels(e);
      if (ls.some(l => /\\b(new|create|buat|tambah)\\s+(project|proyek)\\b/i.test(l)) || ls.some(l => /^(create|buat|new|baru|\\+)$/i.test(l))) return 0;
      if (ls.some(l => /^(create|buat)\\s+(video|film)\\b/i.test(l))) return 1;
      if (ls.some(l => /^(create|buat)\\s+(image|gambar|foto)\\b/i.test(l))) return 2;
      return -1; };
    const candidates = [...document.querySelectorAll('button,[role=button],a,[role=link],div,span,li')]
      .map(e => ({ e, rank: rank(e) })).filter(item => item.rank >= 0)
      // A card and its inner label both match: the smallest element is the card's own face, and a
      // page-sized ancestor that merely contains the words must never be clicked.
      .filter(item => { const r = item.e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.width < innerWidth * 0.9 && r.height < innerHeight * 0.9; })
      .sort((a, b) => a.rank - b.rank
        || (a.e.getBoundingClientRect().width * a.e.getBoundingClientRect().height)
         - (b.e.getBoundingClientRect().width * b.e.getBoundingClientRect().height));
    for (const { e, rank: r } of candidates) {
      e.scrollIntoView({ block: 'center' });
      const rect = e.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      return JSON.stringify({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, label: labels(e).join(' '), rank: r });
    }
    return ''; })()`;
  // The Projects chip on the new home: its innerText may carry a Material
  // icon ligature ("folder Projects") or a count, so labels are checked
  // separately and "projects" only has to be a word in one of them. A
  // zero-size chip returns no point (a dispatched click that hits nothing
  // used to count as success and was never retried).
  const PROJECTS_TAB = `(() => { const labels = e => [e.getAttribute('aria-label'), e.innerText, e.getAttribute('title')].filter(Boolean).map(v => v.replace(/\\s+/g,' ').trim());
    const e = [...document.querySelectorAll('button,[role=button],a,[role=tab],[role=link],div,span,li')]
      .filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.width < innerWidth * 0.9 && r.height < 200; })
      .sort((a, b) => (a.getBoundingClientRect().width * a.getBoundingClientRect().height)
        - (b.getBoundingClientRect().width * b.getBoundingClientRect().height))
      .find(e => labels(e).some(l => /^(projects|proyek|my projects|proyek saya)$/i.test(l) || /\\b(projects|proyek saya|my projects)\\b/i.test(l) && l.length <= 40));
    if (!e) return ''; e.scrollIntoView({ block: 'center' });
    const r = e.getBoundingClientRect();
    if (!r.width || !r.height) return '';
    return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 }); })()`;
  const realClick = async (tab, pointJson) => {
    if (!pointJson) return false;
    let point; try { point = JSON.parse(pointJson); } catch { return false; }
    if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return false;
    return onTab(tab, async cdp => {
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'])
        await cdp.call('Input.dispatchMouseEvent', { type, x: point.x, y: point.y, button: 'left', clickCount: 1 });
      return true;
    }).catch(() => false);
  };
  // Waits until any Flow tab is inside this account's project (a New-project
  // click may open a fresh tab), the page settles back home (redirect), or
  // the budget runs out. Settling home is detected early instead of
  // burning the whole per-account scan deadline on a dead project link.
  const waitProject = async (budgetMs) => {
    const until = Math.min(deadline, Date.now() + budgetMs);
    let homeSettled = 0;
    while (Date.now() < until) {
      await sleep(600);
      const inside = await anyInProject();
      if (inside) {
        const ready = await onTab(inside.tab, cdp => cdp.eval('document.readyState')).catch(() => '');
        if (ready === 'complete' || ready === 'interactive') {
          await clickUntilGone(inside.tab, DISMISS);
          await closeDuplicateFlowTabs(port).catch(() => 0);
          return true;
        }
        continue;
      }
      const current = (await listTabs(port).catch(() => [])).find(item => item.id === first.tab.id);
      if (!current) return false;
      const ready = await onTab(current, cdp => cdp.eval('document.readyState')).catch(() => '');
      if (ready === 'complete' && isFlow(current) && !/\/project\//.test(current.url ?? '')) {
        if (++homeSettled >= 4) return false; // redirected home: this link is dead
      } else homeSettled = 0;
    }
    return !!(await anyInProject());
  };
  const tabNow = async () => (await flowTabs(port).catch(() => []))[0]?.tab ?? first.tab;
  // One interleaved search: dismiss dialogs, open the Projects tab once,
  // collect project links, and look for the New-project button, until the
  // page gives one of them or the search budget runs out. The project list
  // loads after the page does ("Loading ..." shows first).
  let links = [];
  let newProjectPoint = '';
  let projectsTabClicked = false;
  // Project ids already linked from the home feed are showcase/template
  // cards, not this account's projects: opening one under /u/N/ bounces
  // home. Only links that appear after the Projects chip (or already carry
  // this account's /u/N/) are candidates.
  const homeIds = new Set();
  const searchUntil = Math.min(deadline, Date.now() + 25_000);
  while (Date.now() < searchUntil) {
    const tab = await tabNow();
    await clickUntilGone(tab, DISMISS);
    const found = JSON.parse(await onTab(tab, cdp => cdp.eval(PROJECT_LINKS)).catch(() => '[]'));
    if (!projectsTabClicked) {
      for (const link of found) if (!link.own) homeIds.add(link.id);
      const point = await onTab(tab, cdp => cdp.eval(PROJECTS_TAB)).catch(() => '');
      if (point && await realClick(tab, point)) {
        projectsTabClicked = true;
        lastOpen.steps.push('tab Projects dibuka');
        await sleep(1500);
        continue;
      }
      // Chip not hydrated yet: keep looking for it (one early miss used to
      // disable the chip for the whole search), but a New-project/Create
      // card already visible is enough to proceed.
      newProjectPoint = await onTab(tab, cdp => cdp.eval(NEW_PROJECT)).catch(() => '');
      if (newProjectPoint) break;
      await sleep(800);
      continue;
    }
    links = found.filter(link => link.own || !homeIds.has(link.id));
    if (links.length) break;
    newProjectPoint = await onTab(tab, cdp => cdp.eval(NEW_PROJECT)).catch(() => '');
    if (newProjectPoint) break;
    await sleep(800);
  }
  if (Date.now() > deadline) { lastOpen.steps.push('timeout membuka proyek'); return false; }
  // Try the account's own projects first; a dead link (redirect home) falls
  // through to the next candidate and finally to creating a project,
  // instead of failing the whole account.
  const triedIds = new Set();
  for (const link of links) {
    if (triedIds.has(link.id)) continue;
    triedIds.add(link.id);
    const url = account ? `https://flow.google.com/u/${account}/project/${link.id}` : `https://flow.google.com/project/${link.id}`;
    lastOpen.steps.push('buka ' + short(url));
    const tab = await tabNow();
    await onTab(tab, cdp => cdp.call('Page.navigate', { url })).catch(() => {});
    if (await waitProject(12_000)) return true;
    lastOpen.steps.push('proyek tidak terbuka, coba berikutnya');
    if (Date.now() > deadline) { lastOpen.steps.push('timeout membuka proyek'); return false; }
    // Back to THIS account's home for the next attempt / the create button:
    // a bounce may have landed on the default account's home, and creating
    // there would put the project on the wrong account.
    const home = await tabNow();
    await onTab(home, cdp => cdp.call('Page.navigate', { url: flowUrl(account) })).catch(() => {});
    await sleep(1500);
  }
  if (!create) { lastOpen.steps.push('belum ada proyek'); return false; }
  // Create a free empty project so the balance can be read.
  for (let attempt = 0; attempt < 3; attempt++) {
    if (Date.now() > deadline) { lastOpen.steps.push('timeout membuka proyek'); return false; }
    const tab = await tabNow();
    if (inOwnProject(tab)) return true;
    await clickUntilGone(tab, DISMISS);
    let point = await onTab(tab, cdp => cdp.eval(NEW_PROJECT)).catch(() => '');
    if (!point) {
      const tabPoint = await onTab(tab, cdp => cdp.eval(PROJECTS_TAB)).catch(() => '');
      if (tabPoint && await realClick(tab, tabPoint)) {
        await sleep(1500);
        const retryLinks = JSON.parse(await onTab(await tabNow(), cdp => cdp.eval(PROJECT_LINKS)).catch(() => '[]'))
          .filter(link => (link.own || !homeIds.has(link.id)) && !triedIds.has(link.id));
        for (const link of retryLinks) {
          triedIds.add(link.id);
          const url = account ? `https://flow.google.com/u/${account}/project/${link.id}` : `https://flow.google.com/project/${link.id}`;
          lastOpen.steps.push('buka ' + short(url));
          await onTab(await tabNow(), cdp => cdp.call('Page.navigate', { url })).catch(() => {});
          if (await waitProject(12_000)) return true;
          lastOpen.steps.push('proyek tidak terbuka, coba berikutnya');
          await onTab(await tabNow(), cdp => cdp.call('Page.navigate', { url: flowUrl(account) })).catch(() => {});
          await sleep(1500);
        }
        point = await onTab(await tabNow(), cdp => cdp.eval(NEW_PROJECT)).catch(() => '');
      }
    }
    // The home page renders its actions late on a slow VPS: wait for the
    // button instead of three instant misses.
    for (let wait = 0; !point && wait < 8 && Date.now() < deadline; wait++) {
      await sleep(1000);
      point = await onTab(await tabNow(), cdp => cdp.eval(NEW_PROJECT)).catch(() => '');
    }
    if (!point) { lastOpen.steps.push('tombol New project tidak ada'); continue; }
    lastOpen.steps.push('buat proyek baru');
    // Attempt 2+ clicks synthetically first: a CDP click at stale coords
    // (page scrolled after measuring) silently misses.
    if (attempt > 0 || !(await realClick(await tabNow(), point))) {
      // Fall back to a synthetic click when CDP mouse events are refused.
      await onTab(await tabNow(), cdp => cdp.eval(`(() => { const labels = e => [e.getAttribute('aria-label'), e.innerText, e.getAttribute('title')].filter(Boolean).map(v => v.replace(/\\s+/g,' ').trim());
        const rank = e => { const ls = labels(e);
          if (ls.some(l => /\\b(new|create|buat|tambah)\\s+(project|proyek)\\b/i.test(l)) || ls.some(l => /^(create|buat|new|baru|\\+)$/i.test(l))) return 0;
          if (ls.some(l => /^(create|buat)\\s+(video|film)\\b/i.test(l))) return 1;
          if (ls.some(l => /^(create|buat)\\s+(image|gambar|foto)\\b/i.test(l))) return 2;
          return -1; };
        const e = [...document.querySelectorAll('button,[role=button],a,[role=link],div,span,li')]
          .map(el => ({ el, rank: rank(el) })).filter(item => item.rank >= 0)
          .filter(item => { const r = item.el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.width < innerWidth * 0.9 && r.height < innerHeight * 0.9; })
          .sort((a, b) => a.rank - b.rank
            || (a.el.getBoundingClientRect().width * a.el.getBoundingClientRect().height)
             - (b.el.getBoundingClientRect().width * b.el.getBoundingClientRect().height))[0]?.el;
        if (!e) return false; e.click(); return true; })()`)).catch(() => false);
    }
    if (await waitProject(15_000)) return true;
    lastOpen.steps.push('proyek baru belum terbuka, ulangi');
  }
  const inside = await anyInProject();
  return !!inside;
}
// Discovers the accounts signed in to this window by address, with no clicking at all: Google numbers every
// account of a window (/u/0/, /u/1/, /u/2/, ...), so each number in turn is opened and its account panel read.
// The scan ends when an account shows up a second time: a number that is not signed in does not lead to a sign-in
// page but falls back to the window's default account (seen 2026-11-26: /u/4/ to /u/29/ all showed the account at
// /u/0/), so a repeat, not a miss, is what says the list is finished. That also takes the repeats out of the result.
// Each account appears once, under its lowest number. The tab that was used is put back on the address it had.
// Returns [{ authUser, account, credits, refresh, refreshKind }].
// `balance`: reads the balance of the account the window shows now another way (the pilot), for pages that do
// not show it to the panel reader.
// Replaces a window's remembered accounts with the result of a scan, keeping the useful fields of accounts that are
// still signed in (credits, refill time, problem/gate flags). A scan is run while the window is being moved from one
// account to the next, so balances it reports can be incomplete; preserving the previous metadata keeps the pool of
// many accounts usable instead of briefly forgetting every balance on every rescan.
export function mergeScannedAccounts(previous, scanned, { keepUnvisited = false } = {}) {
  const before = new Map((Array.isArray(previous) ? previous : [])
    .filter(account => account?.account)
    .map(account => [String(account.account).toLowerCase(), account]));
  // One row per account: a scan that met the same account twice (address
  // fallback, case difference) keeps the richer read, never two rows.
  const unique = new Map();
  for (const account of Array.isArray(scanned) ? scanned : []) {
    const key = String(account?.account ?? '').toLowerCase();
    if (!key) continue;
    const seen = unique.get(key);
    const readAt = Date.parse(account?.creditsReadAt ?? '');
    const seenReadAt = Date.parse(seen?.creditsReadAt ?? '');
    if (!seen || (Number.isFinite(account?.credits) && !Number.isFinite(seen?.credits)) ||
        (Number.isFinite(readAt) && (!Number.isFinite(seenReadAt) || readAt > seenReadAt)))
      unique.set(key, account);
  }
  const mergedRows = [...unique.values()].map(account => {
    const kept = before.get(String(account?.account ?? '').toLowerCase()) ?? {};
    const merged = {
      ...kept,
      ...account,
      credits: Number.isFinite(account?.credits) ? account.credits : kept.credits ?? null,
      refresh: account?.refresh ?? kept.refresh ?? null,
      refreshKind: account?.refreshKind ?? kept.refreshKind ?? null,
    };
    // A remembered balance keeps its original read time: only a balance
    // actually read in this scan carries a new creditsReadAt.
    merged.creditsReadAt = account?.creditsReadAt ?? kept.creditsReadAt;
    merged.scanAttemptedAt = account?.scanAttemptedAt ?? kept.scanAttemptedAt;
    if (merged.scanAttemptedAt === undefined) delete merged.scanAttemptedAt;
    if (!merged.creditsReadAt) delete merged.creditsReadAt;
    if (account?.gate ?? kept.gate) merged.gate = account?.gate ?? kept.gate;
    if (account?.problem ?? kept.problem) merged.problem = account?.problem ?? kept.problem;
    // A scan that just proved this account signed in with a readable
    // balance is newer evidence than an old switch failure: clear the
    // problem/rest it left, or every non-active account stays locked out
    // until its rest expires and the next job re-triggers the chain
    // (2026-12-18: 9 accounts with 50 credits, none renderable). The age
    // gate is the exception: only the owner in the window clears that.
    const provenReady = Number.isFinite(account?.credits) &&
      merged.gate !== 'AGE_RESTRICTED' && account?.problem !== 'account_age_restricted';
    const freshKept = Number.isFinite(kept.credits) && Date.now() - Date.parse(kept.creditsReadAt ?? '') < 20 * 60_000;
    if (!Number.isFinite(account?.credits) && freshKept && kept.scanState === 'ready') { merged.scanState = 'ready'; merged.scanReason = null; }
    if (provenReady) {
      delete merged.problem; delete merged.problemAt; delete merged.restingUntil;
    }
    return merged;
  });
  // A rotating batch scan only visited a few accounts: the rest keep
  // their remembered rows untouched (original creditsReadAt included).
  if (keepUnvisited) {
    const visited = new Set(mergedRows.map(row => String(row.account ?? '').toLowerCase()));
    for (const row of Array.isArray(previous) ? previous : [])
      if (row?.account && !visited.has(String(row.account).toLowerCase())) mergedRows.push(row);
  }
  return mergedRows;
}

/** @typedef {{state:string,authUser?:number,account?:string|null,done?:number,total?:number,reason?:string|null}} ScanProgressEvent */
export const SCAN_ACCOUNT_TIMEOUT_MS = 90_000;
/** @param {number} port @param {{limit?:number,balance?:()=>Promise<number|undefined>,onProgress?:(progress:ScanProgressEvent)=>void,shouldStop?:()=>boolean,accountTimeoutMs?:number}} [options] */
export async function discoverAccounts(port, { limit = 30, balance, onProgress, shouldStop, accountTimeoutMs = SCAN_ACCOUNT_TIMEOUT_MS, deadlineAt = Infinity, known = [], onlyAuthUsers = null, paceMs = 0, allowProjectCreate = true } = {}) {
  // Balances read within the 5-minute scan cadence do not need a project
  // opened again: that per-account project open is the expensive part of
  // a scan (and what failed on every account on the new home,
  // 2026-12-18). The remembered figure keeps its ORIGINAL creditsReadAt
  // below — re-stamping it here made a 15-minute-old balance look live
  // forever, scan after scan, without ever being re-read.
  const knownFresh = new Map((Array.isArray(known) ? known : [])
    .filter(a => a?.account && Number.isFinite(a.credits) && Date.now() - Date.parse(a.creditsReadAt ?? '') < FLOW_BALANCE_FRESH_MS)
    .map(a => [String(a.account).toLowerCase(), a]));
  const first = (await flowTabs(port))[0];
  if (!first) return [];
  const home = first.tab.url;
  const found = [];
  const seen = new Set();
  let misses = 0;
  const order = Array.isArray(onlyAuthUsers) && onlyAuthUsers.length
    ? onlyAuthUsers.filter(n => Number.isInteger(n) && n >= 0 && n < limit)
    : Array.from({ length: limit }, (_, i) => i);
  for (const authUser of order) {
    // Paced, never rushed: Chrome releases the previous account's Flow
    // app before the next navigation loads it again (4 GB VPS swap).
    if (paceMs > 0 && order.indexOf(authUser) > 0) await sleep(paceMs); // pace after every attempt, failures included
    // shouldStop may return the stop reason: a window timeout between
    // accounts is 'scan_timeout', not a cancellation (review 2026-12-24:
    // PR #116 removed the timer relabel, this path still mislabelled it).
    const stop = shouldStop?.();
    if (stop) {
      const reason = typeof stop === 'string' ? stop : 'scan_cancelled';
      onProgress?.({ state: reason === 'scan_timeout' ? 'timeout' : 'cancelled', authUser, done: found.length, total: limit, reason });
      break;
    }
    let deadline = Math.min(Date.now() + accountTimeoutMs, deadlineAt);
    onProgress?.({ state: 'scanning', authUser, done: found.length, total: limit });
    const state = await gotoAccount(port, first.tab, authUser, deadline);
    if (state?.state === 'SCAN_TIMEOUT') {
      onProgress?.({ state: 'timeout', authUser, account: state.account ?? null, done: found.length, total: limit, reason: 'scan_timeout' });
      break;
    }
    // A page that would not load is a miss, not the end: it is not proof that later numbers are taken either.
    // But when even the window's own account (/u/0/) cannot be read, no other number will be: every number that is
    // not signed in shows that same account. Going on would take ~20 s per number for all 30 numbers, and the
    // window would look stuck all that time. Three misses in a row end the scan for the same reason.
    if (!state || state.state === 'NEEDS_LOGIN' || state.state === 'NO_ACCOUNT_BUTTON') {
      if (!onlyAuthUsers && (authUser === 0 || ++misses >= 3)) break;
      continue;
    }
    misses = 0;
    // The account of the page just opened, read from its panel, must agree with the number in its address.
    const seenKey = String(state.account ?? '').toLowerCase();
    // An account whose email could not be read (age-restricted, no credit
    // link) is a miss for THIS number, not proof the scan is done: the
    // empty key used to end the whole scan on the second such account.
    if (seenKey && seen.has(seenKey) && !onlyAuthUsers) break;
    if (seenKey) seen.add(seenKey);
    // Flow's home page no longer shows the balance; a project page still does. So an account whose balance the
    // home page hid is read again inside its first project (no project is created for this).
    let projectState = null;
    let rememberedReadAt = null;
    const fresh = knownFresh.get(String(state.account ?? '').toLowerCase());
    if (!Number.isFinite(state.credits) && fresh) {
      Object.assign(state, { credits: fresh.credits, refresh: fresh.refresh ?? state.refresh, refreshKind: fresh.refreshKind ?? state.refreshKind });
      rememberedReadAt = fresh.creditsReadAt;
    }
    if (!Number.isFinite(state.credits)) {
      // Opening/creating a project on a slow VPS needs its own budget:
      // gotoAccount may already have spent most of the per-account
      // deadline, and starving openProject is what left every balance
      // unreadable. The window-level scan timeout still caps the total.
      // The global scan deadline caps this too: extending per account
      // without a cap let one scan run far past its window timeout.
      deadline = Math.min(Math.max(deadline, Date.now() + 45_000), deadlineAt);
      const opened = await openFirstProject(port, authUser, { create: allowProjectCreate, deadline, expectedAccount: state.account }).catch(() => false);
      projectState = opened ? 'project_open' : Date.now() > deadline ? 'scan_timeout' : lastOpen.steps.some(step => step.includes('belum ada proyek')) ? 'no_project' : 'project_open_failed';
      if (opened) {
      await closeOverlays(port).catch(() => false);
      for (let i = 0; i < 8 && Date.now() <= deadline; i++) {
        const inside = await readActiveAccount(port).catch(() => undefined);
        if (inside?.account === state.account && Number.isFinite(inside.credits)) {
          Object.assign(state, { credits: inside.credits, refresh: inside.refresh ?? state.refresh, refreshKind: inside.refreshKind ?? state.refreshKind });
          break;
        }
        await sleep(1000);
      }
      }
    }
    if (!Number.isFinite(state.credits) && balance && Date.now() <= deadline) {
      const credits = await Promise.race([balance().catch(() => undefined),
        new Promise(resolve => setTimeout(() => resolve(undefined), Math.max(0, deadline - Date.now())))]);
      if (Number.isFinite(credits)) state.credits = credits;
    }
    const read = Number.isFinite(state.credits);
    found.push({ authUser, ...state,
      scanState: state.state === 'AGE_RESTRICTED' ? 'age_restricted' : read ? 'ready' : projectState === 'scan_timeout' ? 'scan_timeout' : projectState === 'no_project' ? 'no_project' : 'credits_unreadable',
      scanReason: read ? null : state.state === 'AGE_RESTRICTED' ? 'age_restricted' : projectState === 'scan_timeout' ? 'scan_timeout' : projectState === 'no_project' ? 'no_project' : projectState === 'project_open_failed' ? 'project_open_failed' : 'credits_not_shown',
      scannedAt: new Date().toISOString(), scanAttemptedAt: new Date().toISOString(),
      // Only a balance read in THIS scan is stamped now; a remembered
      // one keeps the time it was really read.
      ...(read ? { creditsReadAt: rememberedReadAt ?? new Date().toISOString() } : {}) });
    onProgress?.({ state: read ? 'ready' : 'failed', authUser, account: state.account ?? null, done: found.length, total: limit,
      reason: read ? null : projectState === 'scan_timeout' ? 'scan_timeout' : projectState === 'no_project' ? 'no_project' : projectState === 'project_open_failed' ? 'project_open_failed' : 'credits_not_shown' });
    if (projectState === 'scan_timeout') break;
  }
  await onTab(first.tab, cdp => cdp.call('Page.navigate', { url: home })).catch(() => {});
  return found;
}

// Puts this window on `authUser`: the first Flow tab is moved to that account's address and the page is waited
// for. No click is involved, so nothing can be picked by mistake.
// `known` is the account expected there (its email, as discoverAccounts read it). Without it any number is
// accepted, which is not safe: a number that is signed out does not show a sign-in page but the window's default
// account (see discoverAccounts), and a job would then be rendered on the wrong account.
// Resolves with the account's panel once it has loaded. Fails with account_not_in_window when the page does not
// show that account, and puts the window back on the account it had.
export async function switchAccount(port, authUser, known) {
  const first = (await flowTabs(port))[0];
  if (!first) throw Error('no_flow_tab');
  // The same account may already be showing: nothing is reloaded, but the
  // tab may sit on the Flow HOME page (a scan ends back home, and the
  // restore-to-active switch then landed here). Returning home made the
  // pilot fail every 0-credit storyboard draw with flow_not_ready
  // (inProject=false), rested healthy accounts in rotation, and hid the
  // active balance (home shows none) — 2026-12-24 Tas/Mukena stuck while
  // another account had credit. Ensure a project is open, exactly like
  // the switch path below, and read the balance inside it.
  if (first.authUser === authUser) {
    const state = await readOn(first.tab, READ_PANEL);
    // Same gates as the switch path below: an age-gated or signed-out
    // account that happens to already show must not be handed to a job
    // (useAccount would clear its problem and the pilot would fail).
    if (state?.state === 'AGE_RESTRICTED' && (!known || state.account === known))
      throw Error('account_age_restricted');
    if (state?.state !== 'NEEDS_LOGIN' && (!known || state.account === known)) {
      if (!/\/project\//.test(first.tab.url ?? '')) {
        const opened = await openFirstProject(port, authUser,
          { deadline: Date.now() + 60_000, expectedAccount: known ?? state.account });
        if (!opened) throw Error('project_open_failed');
      }
      if (!Number.isFinite(state.credits)) {
        const inside = await readActiveAccount(port).catch(() => undefined);
        if (inside?.account === state.account && Number.isFinite(inside.credits))
          Object.assign(state, { credits: inside.credits, refresh: inside.refresh ?? state.refresh, refreshKind: inside.refreshKind ?? state.refreshKind });
      }
      return { ...state, href: ((await flowTabs(port))[0]?.tab.url ?? state?.href) };
    }
  }
  const home = first.tab.url;
  const state = await gotoAccount(port, first.tab, authUser);
  const good = state && state.state !== 'NEEDS_LOGIN' && state.state !== 'AGE_RESTRICTED' && (!known || state.account === known);
  if (!good) {
    await onTab(first.tab, cdp => cdp.call('Page.navigate', { url: home })).catch(() => {});
    if (state?.state === 'AGE_RESTRICTED') throw Error('account_age_restricted');
    throw Error(state?.account && known ? 'account_mismatch' : 'account_not_in_window');
  }
  // An account's address is its home page; a job can only be rendered inside a project, so one is opened now.
  // Honour the result: proceeding on the home page only made the pilot fail
  // flow_not_ready and rest a healthy account for 30 minutes (audit live).
  const opened = await openFirstProject(port, authUser, { deadline: Date.now() + 60_000, expectedAccount: known ?? state.account });
  if (!opened) throw Error('project_open_failed');
  // The home page hides the balance; inside the project it shows, so it is read there right after the switch.
  if (!Number.isFinite(state.credits)) {
    const inside = await readActiveAccount(port).catch(() => undefined);
    if (inside?.account === state.account && Number.isFinite(inside.credits)) Object.assign(state, { credits: inside.credits, refresh: inside.refresh ?? state.refresh, refreshKind: inside.refreshKind ?? state.refreshKind });
  }
  // The address changed (home -> project): re-read so the number in it is the account's again.
  return { ...state, href: ((await flowTabs(port))[0]?.tab.url ?? state?.href) };
}
