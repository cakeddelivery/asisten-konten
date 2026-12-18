// "Layar connector": shows this machine's Chrome window in the Asiko dashboard and, when nothing is rendering or
// posting, lets the owner click and type in it (sign in to another Google account for Flow, sign in to TikTok),
// without VNC or an SSH tunnel. The connector only calls out to the Asiko server: it waits there until the screen
// page is opened, then sends a picture about once a second and applies the clicks and keys that come back.
// Pure CDP (no dependencies): Node >= 22 ships fetch and WebSocket.

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// The pages the dashboard may open here, by name: an address typed in the dashboard never reaches the window.
export const TARGETS = {
  flow: "https://flow.google.com/?hl=en",
  // Google's own "add another account" page; afterwards it returns to Flow, where the new account then shows up.
  add_google: "https://accounts.google.com/AddSession?hl=id&continue=" + encodeURIComponent("https://flow.google.com/?hl=en"),
  tiktok_studio: "https://www.tiktok.com/tiktokstudio/upload?lang=id-ID",
  tiktok_login: "https://www.tiktok.com/login?lang=id-ID",
};
// Which open tab may be reused for a page: TikTok's pages in a TikTok tab, Google's sign-in in a sign-in tab.
const SITES = { tiktok_studio: /^https:\/\/(www\.)?tiktok\.com\//, tiktok_login: /^https:\/\/(www\.)?tiktok\.com\//, add_google: /^https:\/\/accounts\.google\.com\// };
export const KEYS = {
  Enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
  Backspace: { key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 },
  Tab: { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 },
  Escape: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
  Delete: { key: "Delete", code: "Delete", windowsVirtualKeyCode: 46 },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", windowsVirtualKeyCode: 38 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 },
};
// While the owner works in the window (any click or key from the dashboard), no new render or post starts there and
// the account checks leave the Flow tab alone. It ends with "Selesai" in the dashboard, or a while after the last input.
export const HOLD_MS = 3 * 60_000;
let heldUntil = 0;
export const isControlling = (now = Date.now()) => heldUntil > now;
export const releaseControl = () => { heldUntil = 0; };

// One CDP connection to one tab, kept while that tab is shown.
async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { try { ws.close(); } catch {} reject(new Error("cdp_unreachable")); }, 8000);
    ws.onopen = () => { clearTimeout(timer); resolve(); };
    ws.onerror = () => { clearTimeout(timer); reject(new Error("cdp_unreachable")); };
  });
  let next = 1;
  const pending = new Map();
  ws.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    message.error ? waiter.fail(new Error(message.error.message)) : waiter.ok(message.result);
  });
  ws.addEventListener("close", () => { for (const waiter of pending.values()) waiter.fail(new Error("cdp_closed")); pending.clear(); });
  const call = (method, params = {}, timeoutMs = 10_000) => new Promise((ok, fail) => {
    if (ws.readyState !== WebSocket.OPEN) return fail(new Error("cdp_closed"));
    const id = next++;
    const timer = setTimeout(() => { pending.delete(id); fail(new Error("cdp_timeout " + method)); }, timeoutMs);
    pending.set(id, { ok: value => { clearTimeout(timer); ok(value); }, fail: error => { clearTimeout(timer); fail(error); } });
    ws.send(JSON.stringify({ id, method, params }));
  });
  return { call, open: () => ws.readyState === WebSocket.OPEN, close: () => { try { ws.close(); } catch {} } };
}

const listPages = port => fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(3000) })
  .then(response => response.json()).then(tabs => (Array.isArray(tabs) ? tabs : []).filter(tab => tab.type === "page" && tab.webSocketDebuggerUrl));

// Applies one input from the dashboard to the shown tab. Positions arrive as fractions of the picture (0..1).
export async function applyInput(cdp, input, view) {
  const at = (fx, fy) => ({ x: Math.round(fx * view.width), y: Math.round(fy * view.height) });
  if (input.type === "click") {
    const { x, y } = at(input.x, input.y);
    await cdp.call("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await cdp.call("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
    await sleep(60);
    await cdp.call("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
  } else if (input.type === "scroll") {
    const { x, y } = at(input.x, input.y);
    await cdp.call("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY: input.dy });
  } else if (input.type === "text") {
    await cdp.call("Input.insertText", { text: input.text });
  } else if (input.type === "key" && KEYS[input.key]) {
    const key = KEYS[input.key];
    await cdp.call("Input.dispatchKeyEvent", { type: key.text ? "keyDown" : "rawKeyDown", ...key });
    await cdp.call("Input.dispatchKeyEvent", { type: "keyUp", ...key, text: undefined });
  } else if (input.type === "back") {
    await cdp.call("Runtime.evaluate", { expression: "history.back()" });
  } else if (input.type === "reload") {
    await cdp.call("Page.reload", {});
  }
}

// The loop. `windows()` lists this machine's Chrome windows ({ id, port }); `busy()` says whether a render or a post is
// using the window right now ('render' | 'post' | null): then the picture is still sent, but no input is applied.
export function createScreen({ server, auth, machine, windows, busy, commands = {}, onRelease = async () => {}, log = () => {}, frameMs = 900 }) {
  let running = false;
  let cdp = null, cdpTab = null;
  let chosen = null; // tab id picked in the dashboard
  let note = "";

  const call = (path, init = {}) => fetch(server().replace(/\/$/, "") + path, {
    ...init, headers: { "content-type": "application/json", authorization: auth(), ...(init.headers ?? {}) }, redirect: "error",
  });

  const window0 = () => windows().find(w => typeof w.port === "number");
  // The tab to show: the one picked in the dashboard, else the one in front (the only visible one), else the first.
  async function currentTab(port) {
    const pages = await listPages(port);
    if (chosen && pages.some(tab => tab.id === chosen)) return { pages, tab: pages.find(tab => tab.id === chosen) };
    chosen = null;
    if (cdpTab && pages.some(tab => tab.id === cdpTab.id) && cdp?.open()) {
      const visible = await cdp.call("Runtime.evaluate", { expression: "document.visibilityState", returnByValue: true }).then(r => r.result?.value, () => null);
      if (visible === "visible") return { pages, tab: pages.find(tab => tab.id === cdpTab.id) };
    }
    for (const tab of pages) {
      const probe = await connect(tab.webSocketDebuggerUrl).catch(() => null);
      if (!probe) continue;
      const visible = await probe.call("Runtime.evaluate", { expression: "document.visibilityState", returnByValue: true }, 3000).then(r => r.result?.value, () => null);
      probe.close();
      if (visible === "visible") return { pages, tab };
    }
    return { pages, tab: pages[0] };
  }
  async function attach(tab) {
    if (cdp?.open() && cdpTab?.id === tab.id) return cdp;
    cdp?.close();
    cdp = await connect(tab.webSocketDebuggerUrl);
    cdpTab = tab;
    return cdp;
  }
  function detach() { cdp?.close(); cdp = null; cdpTab = null; }

  async function command(input, port, view, isBusy) {
    // Commands that move tabs or type are refused while a render or post works in the window.
    if (isBusy && input.type !== "scan" && input.type !== "scan_cancel" && input.type !== "tiktok") { note = "Sedang " + (isBusy === "post" ? "memposting" : "merender") + ": tunggu sampai selesai."; return; }
    if (input.type === "release") { releaseControl(); chosen = null; await onRelease().catch(() => {}); return; }
    if (input.type === "open_chrome") {
      const run = commands.open_chrome;
      if (!run) { note = "Connector versi ini belum bisa membuka Chrome dari dashboard; perbarui connector."; return; }
      note = "Membuka Chrome/Flow connector…";
      Promise.resolve(run()).then(id => { note = "Chrome/Flow profil " + id + " dibuka; tunggu gambar layar muncul."; },
        error => { note = "Chrome belum bisa dibuka: " + String(error?.message ?? error).slice(0, 120); });
      return;
    }
    heldUntil = Date.now() + HOLD_MS;
    if (input.type === "tab") {
      chosen = input.tabId;
      await fetch(`http://127.0.0.1:${port}/json/activate/${input.tabId}`, { signal: AbortSignal.timeout(3000) }).catch(() => {});
    } else if (input.type === "open" && TARGETS[input.target]) {
      // A tab of the same site is reused (brought to the front and moved to the page), so pressing the button again
      // never piles up tabs. Flow's own tab is never moved away from Flow: the renderer works in it.
      const site = SITES[input.target];
      const pages = await listPages(port).catch(() => []);
      const same = site ? pages.find(tab => site.test(tab.url ?? "")) : undefined;
      if (same) {
        chosen = same.id;
        await fetch(`http://127.0.0.1:${port}/json/activate/${same.id}`, { signal: AbortSignal.timeout(3000) }).catch(() => {});
        if (!(input.target === "tiktok_studio" && /tiktokstudio/.test(same.url ?? ""))) {
          const page = await attach(same).catch(() => null);
          await page?.call("Page.navigate", { url: TARGETS[input.target] }).catch(() => {});
        }
      } else {
        const made = await fetch(`http://127.0.0.1:${port}/json/new?${TARGETS[input.target]}`, { method: "PUT", signal: AbortSignal.timeout(5000) })
          .then(r => r.json()).catch(() => null);
        if (made?.id) chosen = made.id;
      }
    } else if (input.type === "close") {
      const pages = await listPages(port).catch(() => []);
      // The last tab is never closed: Chrome would quit with it.
      if (pages.length > 1) await fetch(`http://127.0.0.1:${port}/json/close/${input.tabId}`, { signal: AbortSignal.timeout(3000) }).catch(() => {});
      if (chosen === input.tabId) chosen = null;
    } else if (input.type === "scan" || input.type === "scan_cancel" || input.type === "tiktok") {
      const run = commands[input.type];
      if (run) { note = input.type === "scan" ? "Memindai akun Flow…" : input.type === "scan_cancel" ? "Pindai akun Flow dibatalkan." : "Membaca akun TikTok…"; Promise.resolve(run()).then(() => { note = input.type === "scan" ? "Pindai akun Flow selesai." : input.type === "scan_cancel" ? "Pindai akun Flow dibatalkan." : "Akun TikTok dibaca ulang."; }, error => { note = "Gagal: " + String(error?.message ?? error).slice(0, 80); }); }
    } else if (cdp) {
      await applyInput(cdp, input, view);
    }
  }

  async function frame() {
    const win = window0();
    if (!win) return { image: "", width: 0, height: 0, tabs: [], tabId: null, note: "Chrome connector mati/belum berjalan di mesin ini (profil DISCONNECTED). Watchdog membuka lagi otomatis; tekan Buka Chrome/Flow untuk membuka sekarang — profil dan sesi tidak dihapus." };
    const { pages, tab } = await currentTab(win.port);
    if (!tab) return { image: "", width: 0, height: 0, tabs: [], tabId: null, note: "Jendela Chrome tidak punya tab." };
    const page = await attach(tab);
    const metrics = await page.call("Page.getLayoutMetrics").catch(() => null);
    const viewport = metrics?.cssVisualViewport ?? metrics?.visualViewport;
    const width = Math.max(1, Math.round(viewport?.clientWidth ?? 1280)), height = Math.max(1, Math.round(viewport?.clientHeight ?? 800));
    // A tab that is not in front draws nothing: the capture then times out, which is reported instead of a picture.
    const shot = await page.call("Page.captureScreenshot", { format: "jpeg", quality: 55, captureBeyondViewport: false }, 6000).catch(() => null);
    return { image: shot?.data ?? "", width, height, port: win.port, tabId: tab.id,
      tabs: pages.map(item => ({ id: item.id, title: item.title ?? "", url: item.url ?? "" })) };
  }

  async function session() {
    log("Layar connector dibuka dari dashboard.");
    let want = true, misses = 0;
    while (running && want) {
      const started = Date.now();
      const isBusy = busy();
      let shot;
      try { shot = await frame(); misses = 0; }
      catch (error) { detach(); shot = { image: "", width: 0, height: 0, tabs: [], tabId: null, note: "Gagal mengambil gambar: " + String(error?.message ?? error).slice(0, 80) }; misses++; }
      const body = { machine: machine(), image: shot.image, width: shot.width, height: shot.height, tabs: shot.tabs, tabId: shot.tabId,
        busy: isBusy, controlling: isControlling(), note: note || shot.note || undefined };
      note = "";
      const answer = await call("/api/connector/screen", { method: "POST", body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) })
        .then(r => r.ok ? r.json() : null).catch(() => null);
      if (!answer) { misses++; if (misses > 5) break; await sleep(2000); continue; }
      want = !!answer.want;
      if (!answer.control && isControlling() && !answer.inputs?.length) { releaseControl(); chosen = null; await onRelease().catch(() => {}); }
      for (const input of Array.isArray(answer.inputs) ? answer.inputs : []) {
        try { await command(input, shot.port, shot, busy()); }
        catch (error) { note = "Gagal: " + String(error?.message ?? error).slice(0, 80); detach(); }
      }
      await sleep(Math.max(150, frameMs - (Date.now() - started)));
    }
    detach();
    chosen = null;
    if (isControlling()) { releaseControl(); await onRelease().catch(() => {}); }
    log("Layar connector ditutup.");
  }

  async function loop() {
    while (running) {
      if (!server()) { await sleep(30_000); continue; }
      const waited = await call("/api/connector/screen?machine=" + encodeURIComponent(machine()), { signal: AbortSignal.timeout(40_000) })
        .then(r => r.ok ? r.json() : r.status === 404 ? { gone: true } : null).catch(() => null);
      // An Asiko server without this feature yet: ask again much later.
      if (waited?.gone) { await sleep(10 * 60_000); continue; }
      if (!waited) { await sleep(15_000); continue; }
      if (waited.want) await session().catch(error => log("Layar connector berhenti: " + error?.message));
    }
  }
  return {
    start() { if (running) return false; running = true; loop(); return true; },
    stop() { running = false; detach(); },
  };
}
