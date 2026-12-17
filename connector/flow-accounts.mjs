// Several Google accounts in ONE Chrome window, so twenty accounts need two windows, not twenty browsers.
//
// How an account is chosen: Google numbers every account signed in to a window, and Flow serves each of them
// at its own address (/u/0/ is written without a number, then /u/1/, /u/2/, ...). So the window is put on an
// account simply by opening that address: nothing is clicked, so no account can ever be picked by mistake.
// (Flow's "Switch account" link opens Google's chooser, which only accepts real mouse events; the addresses
// need neither.)
//
// Pure CDP (no dependencies): Node >= 22 ships fetch and WebSocket.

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
const CREDIT_LINK = `[...document.querySelectorAll('a')].find(e => /Google Flow credits|kredit.*Flow|Flow.*kredit/i.test(e.innerText))`;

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
    const shown = page.match(/(\\d[\\d.,]*)\\s*(?:Google Flow\\s*)?credits\\b/i) ?? page.match(/(\\d[\\d.,]*)\\s*kredit\\b/i);
    const n = shown ? Number(shown[1].replace(/[^0-9]/g, '')) : NaN;
    const daily = page.match(/Credits refresh daily at (\\d{1,2}:\\d{2}\\s?(?:AM|PM))/i);
    const dated = page.match(/Resets ([A-Z][a-z]{2} \\d{1,2} at \\d{1,2}:\\d{2}\\s?(?:AM|PM))/i);
    return JSON.stringify({ state: 'READY', layout: 'google-bar', credits: Number.isNaN(n) ? null : n,
      refresh: daily?.[1] ?? dated?.[1] ?? null, refreshKind: daily ? 'daily' : dated ? 'date' : null, account, href: location.href });
  }
  btn.click();
  let link = null;
  for (let i = 0; i < 16 && !link; i++) { await wait(300); link = ${CREDIT_LINK}; }
  const panel = link ? link.closest('[role=dialog],[role=menu],cdk-overlay-container,mat-mdc-menu-panel') : null;
  const text = panel ? (panel.innerText || '').replace(/\\s+/g, ' ') : '';
  // English pages name the button "Close account panel", Indonesian ones "Tutup". Left open, the panel hides the rest
  // of the page from the pilot (its buttons are found by role), so Escape closes it when no button matched.
  const close = panel ? [...panel.querySelectorAll('button,[role=button]')].find(e => /^(close( account panel)?|tutup( panel akun)?)$/i.test(name(e))) : null;
  if (close) close.click();
  else document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
  await wait(300);
  if (!link) return JSON.stringify({ state: 'NO_CREDIT_LINK' });
  const n = Number(link.innerText.replace(/[^0-9]/g, ''));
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
    .find(e => /^(close account panel|close|tutup|tutup panel akun)$/i.test(label(e)));
  if (button) { button.click(); return true; }
  const backdrop = document.querySelector('.cdk-overlay-backdrop.cdk-overlay-backdrop-showing');
  if (backdrop) { backdrop.click(); return true; }
  if (document.querySelector('[role=dialog],[role=menu]')) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true })); return true; }
  return false;
})()`;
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

// Reads one Flow tab's account panel and returns it as an object.
const readOn = (tab, expression = READ_PANEL) => onTab(tab, cdp => cdp.eval(expression).then(JSON.parse));

// Which account Flow is signed in as in the window, with its balance: { authUser, account, credits, ... }.
// Reads the first Flow tab. Undefined when the window has no Flow tab open.
export async function readActiveAccount(port) {
  const first = (await flowTabs(port))[0];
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
  const done = await openProject(port, authUser, options).catch(error => { lastOpen.steps.push('error ' + String(error?.message ?? error).slice(0, 40)); return false; });
  const end = (await flowTabs(port).catch(() => []))[0]?.tab.url;
  lastOpen.steps.push((done ? 'ok di ' : 'berakhir di ') + (end ? short(end) : 'tanpa tab Flow'));
  return done;
}
async function openProject(port, authUser, { create = true, deadline = Infinity } = {}) {
  const first = (await flowTabs(port))[0];
  if (!first) { lastOpen.steps.push('tidak ada tab Flow'); return false; }
  lastOpen.steps.push('dari ' + short(first.tab.url));
  // The account number of the address (u/0 is written without a number), so the project is opened FOR that account
  // and never for the window's default one.
  const account = Number.isInteger(authUser) ? authUser : first.authUser ?? 0;
  const inOwnProject = tab => /\/project\//.test(tab.url ?? '') && (account === 0 || (tab.url ?? '').includes(`/u/${account}/`));
  // The account panel is opened to read the balance and its own close button does not always work; left open it
  // covers the page and "New project" would be clicked underneath it.
  const CLOSE_PANEL = `(() => { const b = [...document.querySelectorAll('[role=dialog] button,[role=dialog] [role=button],[role=menu] button,[role=menu] [role=button]')]
    .find(e => /^(close account panel|close|tutup)$/i.test((e.getAttribute('aria-label') ?? e.innerText ?? '').replace(/\\s+/g,' ').trim())); if (!b) return false; b.click(); return true; })()`;
  // A project (new or not) can open with a "What's new / Get started" dialog over the page; it hides the asset
  // list the pilot needs.
  const DISMISS = `(() => { const b = [...document.querySelectorAll('[role=dialog] button,[role=dialog] [role=button]')]
    .find(e => /^(get started|got it|tutup|close|skip|continue)$/i.test((e.getAttribute('aria-label') ?? e.innerText ?? '').replace(/\\s+/g,' ').trim())); if (!b) return false; b.click(); return true; })()`;
  const clickUntilGone = async (tab, expression) => {
    for (let i = 0; i < 3; i++) {
      if (!(await onTab(tab, cdp => cdp.eval(expression)).catch(() => false))) break;
      await sleep(500);
    }
  };
  if (inOwnProject(first.tab)) { await clickUntilGone(first.tab, DISMISS); return true; }
  await clickUntilGone(first.tab, CLOSE_PANEL);
  // The project list loads after the page does ("Loading ..." shows first), so it is given time to appear.
  const FIRST_PROJECT = `[...document.querySelectorAll('a[href*="/project/"]')][0]?.getAttribute('href') ?? ''`;
  const NEW_PROJECT = `(() => { const label = e => (e.getAttribute('aria-label') ?? e.innerText ?? '').replace(/\\s+/g,' ').trim();
    const e = [...document.querySelectorAll('button,[role=button],a')].find(e => /^(add\\s*)?(new|create|buat|tambah)\\s*(project|proyek)$/i.test(label(e)) || /^(new|create|buat)\\s+(project|proyek)\\b/i.test(label(e)));
    if (!e) return false; e.click(); return true; })()`;
  const PROJECTS_TAB = `(() => { const e = [...document.querySelectorAll('button,[role=button],a')].find(e => /^(projects|proyek)$/i.test((e.getAttribute('aria-label') ?? e.innerText ?? '').replace(/\\s+/g,' ').trim())); if (!e) return false; e.click(); return true; })()`;
  let href = '';
  for (let i = 0; i < 20 && !href; i++) {
    if (Date.now() > deadline) { lastOpen.steps.push('timeout membuka proyek'); return false; }
    href = await onTab(first.tab, cdp => cdp.eval(FIRST_PROJECT)).catch(() => '');
    if (!href) await sleep(700);
  }
  if (href) {
    // A project link is written "/project/<id>" (and "/u/N/project/<id>" for the other accounts). The account's own
    // number is always put in, so the project opens under the account that was switched to.
    const projectId = /\/project\/([0-9a-f-]{36})/i.exec(href)?.[1];
    if (!projectId) { lastOpen.steps.push('link proyek tidak terbaca'); return false; }
    const url = `https://flow.google.com/u/${account}/project/${projectId}`;
    lastOpen.steps.push('buka ' + short(url));
    await onTab(first.tab, cdp => cdp.call('Page.navigate', { url })).catch(() => {});
  } else {
    // No project yet for this account: create one (not while only reading balances).
    if (!create) { lastOpen.steps.push('belum ada proyek'); return false; }
    let created = await onTab(first.tab, cdp => cdp.eval(NEW_PROJECT)).catch(() => false);
    if (!created) {
      // Newer Flow home: no New project button until the Projects tab is open.
      await onTab(first.tab, cdp => cdp.eval(PROJECTS_TAB)).catch(() => false);
      await sleep(1200);
      const retryHref = await onTab(first.tab, cdp => cdp.eval(FIRST_PROJECT)).catch(() => '');
      if (retryHref) { lastOpen.steps.push('proyek ditemukan di tab Projects'); return openProject(port, authUser, { create, deadline }); }
      created = await onTab(first.tab, cdp => cdp.eval(NEW_PROJECT)).catch(() => false);
    }
    if (!created) { lastOpen.steps.push('tombol New project tidak ada'); return false; }
    lastOpen.steps.push('buat proyek baru');
    await sleep(1500);
  }
  for (let i = 0; i < 30; i++) {
    if (Date.now() > deadline) { lastOpen.steps.push('timeout membuka proyek'); return false; }
    await sleep(700);
    const current = (await listTabs(port)).find(item => item.id === first.tab.id);
    if (!current) return false;
    const { result } = await onTab(current, cdp => cdp.call('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true })).catch(() => ({ result: { value: '' } }));
    if (inOwnProject(current) && result?.value === 'complete') { await clickUntilGone(current, DISMISS); return true; }
  }
  const last = (await listTabs(port)).find(item => item.id === first.tab.id);
  return last ? inOwnProject(last) : false;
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
export function mergeScannedAccounts(previous, scanned) {
  const before = new Map((Array.isArray(previous) ? previous : [])
    .filter(account => account?.account)
    .map(account => [String(account.account).toLowerCase(), account]));
  return (Array.isArray(scanned) ? scanned : []).map(account => {
    const kept = before.get(String(account?.account ?? '').toLowerCase()) ?? {};
    const merged = {
      ...kept,
      ...account,
      credits: Number.isFinite(account?.credits) ? account.credits : kept.credits ?? null,
      refresh: account?.refresh ?? kept.refresh ?? null,
      refreshKind: account?.refreshKind ?? kept.refreshKind ?? null,
    };
    if (account?.gate ?? kept.gate) merged.gate = account?.gate ?? kept.gate;
    if (account?.problem ?? kept.problem) merged.problem = account?.problem ?? kept.problem;
    return merged;
  });
}

/** @typedef {{state:string,authUser?:number,account?:string|null,done?:number,total?:number,reason?:string|null}} ScanProgressEvent */
export const SCAN_ACCOUNT_TIMEOUT_MS = 60_000;
/** @param {number} port @param {{limit?:number,balance?:()=>Promise<number|undefined>,onProgress?:(progress:ScanProgressEvent)=>void,shouldStop?:()=>boolean,accountTimeoutMs?:number}} [options] */
export async function discoverAccounts(port, { limit = 30, balance, onProgress, shouldStop, accountTimeoutMs = SCAN_ACCOUNT_TIMEOUT_MS } = {}) {
  const first = (await flowTabs(port))[0];
  if (!first) return [];
  const home = first.tab.url;
  const found = [];
  const seen = new Set();
  let misses = 0;
  for (let authUser = 0; authUser < limit; authUser++) {
    if (shouldStop?.()) { onProgress?.({ state: 'cancelled', authUser, done: found.length, total: limit, reason: 'scan_cancelled' }); break; }
    const deadline = Date.now() + accountTimeoutMs;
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
      if (authUser === 0 || ++misses >= 3) break;
      continue;
    }
    misses = 0;
    // The account of the page just opened, read from its panel, must agree with the number in its address.
    if (seen.has(state.account)) break;
    seen.add(state.account);
    // Flow's home page no longer shows the balance; a project page still does. So an account whose balance the
    // home page hid is read again inside its first project (no project is created for this).
    let projectState = null;
    if (!Number.isFinite(state.credits)) {
      const opened = Date.now() > deadline ? false : await openFirstProject(port, authUser, { create: true, deadline }).catch(() => false);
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
      scannedAt: new Date().toISOString(),
      ...(read ? { creditsReadAt: new Date().toISOString() } : {}) });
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
  // The same account may already be showing: then nothing is reloaded.
  if (first.authUser === authUser) {
    const state = await readOn(first.tab, READ_PANEL);
    if (!known || state.account === known) return state;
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
  await openFirstProject(port, authUser);
  // The home page hides the balance; inside the project it shows, so it is read there right after the switch.
  if (!Number.isFinite(state.credits)) {
    const inside = await readActiveAccount(port).catch(() => undefined);
    if (inside?.account === state.account && Number.isFinite(inside.credits)) Object.assign(state, { credits: inside.credits, refresh: inside.refresh ?? state.refresh, refreshKind: inside.refreshKind ?? state.refreshKind });
  }
  // The address changed (home -> project): re-read so the number in it is the account's again.
  return { ...state, href: ((await flowTabs(port))[0]?.tab.url ?? state?.href) };
}
